import type { Pool, QueryResultRow } from 'pg';
import type { ApiKeysRepository } from '../api-keys/api-keys.module.js';

// This interface belongs to the isolated trusted verifier, outside the HTTP app.
export interface SyntheticPaymentEvidence {
  customerId: string;
  orderId: string;
  claimGeneration: string;
  attemptId: string;
  provider: string;
  merchantRealm: string;
  transactionId: string;
  eventId: string;
  amount: string;
  currency: string;
  succeededAt: string;
  payloadDigest: string;
}

interface Payment {
  paymentId: string;
  orderId: string;
  customerId: string;
  automaticFulfillment: boolean;
  exception: string | null;
  syntheticOnly: true;
}

interface Fulfilled {
  outcome: 'FULFILLED';
  created: boolean;
  orderId: string;
  customerId: string;
  paymentId: string;
  allocationId: string;
  entitlementId: string;
  keyId: string;
  generation: number;
  delivery: 'REQUIRED' | 'UNCERTAIN' | 'ACKNOWLEDGED';
}

interface Reissued {
  outcome: 'REISSUED' | 'REPLAY';
  created: boolean;
  orderId: string;
  customerId: string;
  entitlementId: string;
  keyId: string;
  generation: number;
}

type LocalResult = Fulfilled | {
  outcome: 'REVIEW' | 'OUTSTANDING';
  orderId?: string;
  reason?: string | null;
};

interface FulfillmentLease {
  id: string;
  lease_token: string;
}

/** Explicit fixture receiver whose identity is established by the invoking harness. */
export interface SyntheticCustomerReceiver {
  readonly customerId: string;
  receive(metadata: Pick<Fulfilled,'entitlementId'|'keyId'|'generation'>, rawKey: string): Promise<boolean>;
}

/** Instantiate only with a narrowly granted fixture pool. The application does not register this service. */
export class FixtureFulfillment {
  constructor(private readonly pool: Pick<Pool,'connect'>,
    private readonly keys: Pick<ApiKeysRepository,'generate'>,
    private readonly approvedEndpoints: () => string[]) {}

  async accept(evidence: SyntheticPaymentEvidence, receiver?: SyntheticCustomerReceiver) {
    if (typeof evidence.amount!=='string' || !/^(0|[1-9][0-9]{0,18})$/.test(evidence.amount) ||
        BigInt(evidence.amount)>9223372036854775807n) {
      throw new RangeError('Invalid synthetic payment amount');
    }
    // Idempotent payment replay is the recovery lookup if this COMMIT reply is lost.
    const [row]=await this.committed<{result:Payment}>(
      'SELECT public.commerce_verify_payment_fixture($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
      [evidence.customerId,evidence.orderId,evidence.claimGeneration,evidence.attemptId,
        evidence.provider,evidence.merchantRealm,evidence.transactionId,evidence.eventId,
        evidence.amount,evidence.currency,evidence.succeededAt,evidence.payloadDigest]);
    const payment=row.result;
    if (!payment.automaticFulfillment) return {payment,fulfillment:null};
    let fulfillment: LocalResult;
    try {
      const due=await this.lease(1,payment.paymentId);
      fulfillment=due.length ? await this.fulfill(due[0],receiver) : await this.lookup(payment.paymentId);
    } catch {
      fulfillment=await this.lookup(payment.paymentId);
    }
    return {payment,fulfillment};
  }

  async recover(limit: number, receiver?: SyntheticCustomerReceiver) {
    const due=await this.lease(limit,null);
    let fulfilled=0;
    for (const attempt of due) {
      const result=await this.fulfill(attempt,receiver);
      if (result.outcome==='FULFILLED' && result.created) fulfilled++;
    }
    return fulfilled;
  }

  async reissue(receiver: SyntheticCustomerReceiver, entitlementId: string, generation: number, operationId: string) {
    const key=this.keys.generate();
    const [row]=await this.committed<{result:Reissued}>(
      'SELECT public.commerce_reissue_key_fixture($1,$2,$3,$4,$5,$6) AS result',
      [receiver.customerId,entitlementId,generation,operationId,key.id,key.hash]);
    await this.deliver(row.result,key.raw,receiver);
    return row.result;
  }

  private lease(limit: number,paymentId: string|null) {
    return this.committed<FulfillmentLease>('SELECT * FROM public.commerce_lease_fulfillment_fixture($1,$2)',[limit,paymentId]);
  }

  private async fulfill(attempt: FulfillmentLease, receiver?: SyntheticCustomerReceiver): Promise<LocalResult> {
    let commitAttempted=false;
    try {
      const key=this.keys.generate();
      const [row]=await this.committed<{result:LocalResult}>(
        'SELECT public.commerce_fulfill_fixture($1,$2,$3,$4) AS result',
        [attempt.id,key.id,key.hash,this.approvedEndpoints()],()=>{commitAttempted=true;});
      if (row.result.outcome==='FULFILLED') await this.deliver(row.result,key.raw,receiver);
      return row.result;
    } catch (error) {
      // Inspect the committed result first. A failed acknowledgement may hide a receipt.
      const persisted=await this.lookup(attempt.id);
      if (persisted.outcome!=='OUTSTANDING') return persisted;
      if (typeof error==='object' && error!==null && 'code' in error && error.code==='P0020') {
        try {
          await this.committed('SELECT public.commerce_classify_elapsed_fixture($1,$2)',[attempt.id,attempt.lease_token]);
        } catch {
          // Payment truth stays outstanding if the classification cannot commit.
        }
      } else if (!commitAttempted) {
        try {
          await this.committed('SELECT public.commerce_note_fulfillment_failure_fixture($1,$2)',[attempt.id,attempt.lease_token]);
        } catch {
          // Preserve the outstanding fact and its unconfirmed lease if the database cannot record the failure.
        }
      }
      // A status lookup is safe after an ambiguous COMMIT. It grants no right to disclose.
      return this.lookup(attempt.id);
    }
  }

  private async lookup(paymentId: string): Promise<LocalResult> {
    try {
      const [row]=await this.committed<{result:LocalResult|null}>(
        'SELECT public.commerce_fulfillment_status_fixture($1) AS result',[paymentId]);
      if (row.result) return row.result;
    } catch {
      // The durable payment remains discoverable independently of this lookup.
    }
    return {outcome:'OUTSTANDING',reason:'FULFILLMENT_OUTCOME_UNCONFIRMED'};
  }

  private async deliver(result: Fulfilled|Reissued,raw: string,receiver?: SyntheticCustomerReceiver) {
    if (!result.created || receiver?.customerId!==result.customerId) return;
    const args=[result.customerId,result.orderId,result.keyId,result.generation];
    try {
      const sql='SELECT public.commerce_delivery_fixture($1,$2,$3,$4,$5) AS allowed';
      const [authorization]=await this.committed<{allowed:boolean}>(sql,[...args,false]);
      if (authorization.allowed && await receiver.receive({
        entitlementId:result.entitlementId,keyId:result.keyId,generation:result.generation
      },raw)===true) {
        await this.committed(sql,[...args,true]);
      }
    } catch {
      // Never log receiver exceptions. Authorized delivery stays uncertain without acknowledgement.
    }
  }

  private async committed<Row extends QueryResultRow=QueryResultRow>(sql:string,values:unknown[],
    onCommitAttempt?:()=>void): Promise<Row[]> {
    const client=await this.pool.connect();
    let commitStarted=false;
    let discard=false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'");
      const {rows}=await client.query<Row>(sql,values);
      commitStarted=true;
      onCommitAttempt?.();
      await client.query('COMMIT');
      return rows;
    } catch (error) {
      discard=commitStarted;
      try { await client.query('ROLLBACK'); }
      catch { discard=true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}

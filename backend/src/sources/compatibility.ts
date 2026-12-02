import type { PoolClient } from 'pg';

export interface SourceCompatibility {
  sourceId: string;
  allowanceId: string | null;
  profileId: string | null;
  planVersionId: string;
  sourceType: 'MANUAL' | 'EXTERNAL_PURCHASED';
  inventoryPriority: number;
  verifiedValidUntil: string | null;
  validityOrder: string | null;
  evaluatedAt: string;
  requiredValidUntil: string | null;
  checkoutWindowSeconds: number;
  safetyMarginSeconds: number | null;
  capabilityCompatible: boolean;
  operationallyEligible: boolean;
  newSaleCatalogEligible: boolean;
  preliminaryCandidate: boolean;
  preliminaryPublicInventoryEligible: boolean;
  syntheticOnly: boolean;
  capabilityReasons: string[];
  operationalReasons: string[];
  newSaleReasons: string[];
  inventoryReasons: string[];
}

/** Call on the same READ COMMITTED transaction client as the eventual protected consumer. */
export async function evaluateSourceCompatibility(
  client: PoolClient, sourceId: string, planVersionId: string, approvedEndpoints: readonly string[]
): Promise<SourceCompatibility> {
  const result=await client.query<{evaluation:SourceCompatibility}>(
    'SELECT public.source_compatibility($1,$2,$3) AS evaluation',[sourceId,planVersionId,approvedEndpoints]);
  return result.rows[0].evaluation;
}

type OrderedCandidate = SourceCompatibility & {allowanceId:string; validityOrder:string};
const compareIds=(a:string,b:string)=>a<b ? -1 : a>b ? 1 : 0;

export function orderCompatibleSources(
  evaluations: readonly SourceCompatibility[], context: 'PUBLIC' | 'SYNTHETIC_FIXTURE' = 'PUBLIC'
): OrderedCandidate[] {
  return evaluations.filter((item):item is OrderedCandidate=>
    item.allowanceId!==null && item.validityOrder!==null &&
    (context==='PUBLIC' ? item.preliminaryPublicInventoryEligible : item.preliminaryCandidate && item.syntheticOnly)
  ).sort((a,b)=>{
    if (a.sourceType!==b.sourceType) return a.sourceType==='MANUAL' ? -1 : 1;
    const difference=BigInt(a.validityOrder)-BigInt(b.validityOrder);
    if (difference!==0n) return difference<0n ? -1 : 1;
    return a.inventoryPriority-b.inventoryPriority || compareIds(a.sourceId,b.sourceId) || compareIds(a.allowanceId,b.allowanceId);
  });
}

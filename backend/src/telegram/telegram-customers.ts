import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AdminDatabase } from '../admin/database.js';
import { ClientsRepository } from '../clients/clients.module.js';

type TelegramCustomer = { id: string; active: boolean };

@Injectable()
export class TelegramCustomers {
  constructor(private readonly db: AdminDatabase, private readonly clients: ClientsRepository) {}

  private async find(connection: Pick<PoolClient, 'query'>, userId: string): Promise<TelegramCustomer | undefined> {
    const result = await connection.query<TelegramCustomer>(`
      SELECT c.id,c.active FROM public.telegram_customer_identities i
      JOIN public.clients c ON c.id=i.customer_id
      WHERE i.telegram_user_id=$1
    `, [userId]);
    return result.rows[0];
  }

  lookup(userId: string) {
    return this.find(this.db.pool, userId);
  }

  // Internal write operation for trusted callers after payment verification.
  resolveOrCreate(userId: string, transaction?: PoolClient): Promise<TelegramCustomer> {
    const resolve = async (connection: PoolClient) => {
      // Serialize the first Customer creation for this Telegram user across transactions.
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`shop-tns:telegram-user:${userId}`]);
      const existing = await this.find(connection, userId);
      if (existing) return existing;

      const id = await this.clients.create(connection, `Telegram ${userId}`);
      await connection.query(`
        INSERT INTO public.telegram_customer_identities(telegram_user_id,customer_id) VALUES($1,$2)
      `, [userId, id]);
      return { id, active: true };
    };
    return transaction ? resolve(transaction) : this.db.transaction(resolve);
  }
}

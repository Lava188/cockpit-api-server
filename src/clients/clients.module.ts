import { Injectable, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
@Injectable()
export class ClientsRepository {
  async create(connection: PoolClient, name: string) {
    if (!name.trim() || name.length > 200) throw new Error('Client name must contain 1 to 200 characters');
    const id = randomUUID();
    await connection.query('INSERT INTO clients(id,name) VALUES($1,$2)', [id, name.trim()]);
    return id;
  }
}
@Module({ providers: [ClientsRepository], exports: [ClientsRepository] })
export class ClientsModule {}

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminDatabase } from '../admin/database.js';
import { UpstreamPolicy } from '../sources/upstream-policy.js';
import { currentSubscriptionVersion } from './publication.js';

export const shopPageSize = 6;

type Node = { id: string; name: string };
type Product = Node & { categoryId: string };
type Tier = Node & { productId: string; productName: string; categoryId: string };
type Package = Node & {
  versionId: string;
  categoryId: string;
  productId: string;
  productName: string;
  tierId: string;
  tierName: string;
  description: string | null;
  durationSeconds: number;
  price: string;
  modelAccess: 'INHERIT_SOURCE' | 'EXPLICIT_MODEL_RIGHTS';
};
type StockRow = Package & { current: boolean; available: boolean | null };

const publishedShopCatalog = `
  FROM public.plan_versions pv
  JOIN public.plans p ON p.id=pv.plan_id AND (p.product_id,p.service_tier_id)=(pv.product_id,pv.service_tier_id)
  JOIN public.products product ON product.id=p.product_id
  JOIN public.categories category ON category.id=product.category_id
  JOIN public.service_tiers tier ON (tier.id,tier.product_id)=(p.service_tier_id,product.id)
  WHERE pv.publication_status='PUBLISHED' AND ${currentSubscriptionVersion}
    AND pv.currency='XTR' AND pv.price_amount>0 AND pv.duration_seconds>0`;

const packageFields = `p.id,p.name,pv.id AS "versionId",category.id AS "categoryId",
  product.id AS "productId",product.name AS "productName",
  tier.id AS "tierId",tier.name AS "tierName",
  coalesce(nullif(tier.description,''),product.description) AS description,
  pv.duration_seconds AS "durationSeconds",pv.price_amount::text AS price,pv.model_access_policy AS "modelAccess"`;

@Injectable()
export class ShopCatalog {
  constructor(private readonly db: AdminDatabase, private readonly policy: UpstreamPolicy,
    private readonly config?: ConfigService) {}

  private async list<T extends Node>(fields: string, filter: string, ids: string[], offset: number) {
    const { rows } = await this.db.pool.query<T>(`
      SELECT DISTINCT ${fields} ${publishedShopCatalog} ${filter}
      ORDER BY name,id LIMIT ${shopPageSize + 1} OFFSET $${ids.length + 1}`, [...ids, offset]);
    return rows;
  }

  categories(offset: number) {
    return this.list<Node>('category.id,category.name', '', [], offset);
  }

  products(categoryId: string, offset: number) {
    return this.list<Product>('product.id,product.name,category.id AS "categoryId"',
      'AND category.id=$1', [categoryId], offset);
  }

  tiers(categoryId: string, productId: string, offset: number) {
    return this.list<Tier>('tier.id,tier.name,product.id AS "productId",product.name AS "productName",category.id AS "categoryId"',
      'AND category.id=$1 AND product.id=$2', [categoryId, productId], offset);
  }

  packages(productId: string, tierId: string, offset: number) {
    return this.stockPage('AND product.id=$1 AND tier.id=$2', [productId, tierId], offset, shopPageSize + 1);
  }

  async package(tierId: string, versionId: string) {
    return (await this.stockPage('AND tier.id=$1 AND pv.id=$2', [tierId, versionId], 0, 1))[0];
  }

  private async stockPage(filter: string, ids: string[], offset: number, limit: number) {
    const stockFunction = this.config?.get('TELEGRAM_BOT_ENVIRONMENT') === 'test'
      ? 'public.telegram_test_stock' : 'public.commerce_public_stock';
    const { rows } = await this.db.pool.query<StockRow>(`
      WITH page AS MATERIALIZED (
        SELECT ${packageFields} ${publishedShopCatalog} ${filter}
        ORDER BY name,id LIMIT ${limit} OFFSET $3
      ), quotes AS MATERIALIZED (
        SELECT page.*,${stockFunction}(id,$4) AS stock FROM page
      )
      SELECT id,name,"versionId","categoryId","productId","productName","tierId","tierName",
        description,"durationSeconds",price,"modelAccess",
        coalesce(stock->>'planVersionId'="versionId"::text AND
          stock->>'unavailableReason'='COMMERCE_MAINTENANCE',false) AS current,
        (stock->>'stockQuantity')::bigint>0 AS available
      FROM quotes ORDER BY name,id`, [...ids, offset, this.policy.approvedPublicHttps()]);
    // The quote rechecks under the commerce lock. An intervening publication
    // invalidates the page rather than supplying stock for a different version.
    if (rows.some(row => row.available === null)) throw new Error('Missing public stock result');
    if (rows.some(row => !row.current)) return [];
    return rows.map(({ current, available, ...row }) => ({ ...row, available: available === true }));
  }
}

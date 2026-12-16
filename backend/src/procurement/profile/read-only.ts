import { performance } from 'node:perf_hooks';
import { DefinitiveRejection, ReadFailure, UncertainOutcome, type CatalogTarget, type SupplierTarget } from '../connector.js';
import type { OperationName } from './contract.js';
import { ProfileOperations, type DeliveryOrder, type OrderLookupContext, type ProfiledConnectorOptions } from './profiled-connector.js';

function reasonCode(error: unknown): string {
  return error instanceof ReadFailure || error instanceof DefinitiveRejection || error instanceof UncertainOutcome
    ? error.reason : 'READ_FAILED';
}

export class ReadOnlyExecutor {
  readonly #operations: ProfileOperations;

  constructor(options: ProfiledConnectorOptions) {
    this.#operations = new ProfileOperations(options, true);
  }

  async create(): Promise<never> {
    throw new ReadFailure('READ_ONLY_OPERATION', false);
  }

  async catalog(target: CatalogTarget, signal: AbortSignal) {
    return (await this.#operations.run('catalog', target, {}, signal)).value;
  }

  async balance(target: SupplierTarget, signal: AbortSignal) {
    return (await this.#operations.run('balance', target, {}, signal)).value;
  }

  async lookup(target: SupplierTarget, key: Partial<OrderLookupContext> & ({ orderId: string } | { reference: string }), signal: AbortSignal) {
    const result = await this.#operations.lookup(target, key, signal);
    return result.deliverySuppressed === undefined ? result.value : { ...result.value, deliverySuppressed: result.deliverySuppressed };
  }

  async deliveries(target: SupplierTarget, order: DeliveryOrder, signal: AbortSignal) {
    return (await this.#operations.run('deliveries', target, order, signal)).value;
  }

  async verify(target: CatalogTarget, reference: string, signal: AbortSignal) {
    return (await this.#operations.run('verify', target, { resourceRef: reference }, signal)).value;
  }

  async testConnection(target: SupplierTarget, signal: AbortSignal) {
    const summarize = async (operation: Extract<OperationName, 'balance' | 'catalog'>) => {
      const start = performance.now();
      let httpStatusClass: string | null = null;
      let reason: string | null = null;
      let itemCount: number | null = null;
      try {
        const result = await this.#operations.run(operation, target, {}, signal, { onStatus: status => {
          httpStatusClass = Math.trunc(status / 100) + 'xx';
        } });
        if (result.operation === 'catalog') itemCount = result.value.items.length;
      } catch (error) { reason = reasonCode(error); }
      return { operation, ok: reason === null, httpStatusClass, reason, itemCount,
        durationMs: Math.round(performance.now() - start) };
    };
    return [await summarize('balance'), await summarize('catalog')];
  }

  async previewCatalog(target: CatalogTarget, signal: AbortSignal) {
    try {
      const { items } = await this.catalog(target, signal);
      return { rows: items.slice(0, 50), errors: [] };
    } catch (error) {
      return { rows: [], errors: [{ code: reasonCode(error) }] };
    }
  }
}

/** In-memory round robin by owner, with FIFO order within each owner. */
export class FairQueue<T> {
  private readonly owners = new Map<string, Map<string, T>>();
  private readonly keyOwners = new Map<string, string>();
  private lastOwner: string | undefined;

  get size(): number {
    return this.keyOwners.size;
  }

  /** A pending key is unique globally; duplicates have no effect. */
  enqueue(key: string, ownerId: string, value: T): void {
    if (this.keyOwners.has(key)) return;
    let items = this.owners.get(ownerId);
    if (!items) {
      items = new Map();
      this.owners.set(ownerId, items);
    }
    items.set(key, value);
    this.keyOwners.set(key, ownerId);
  }

  remove(key: string): boolean {
    const ownerId = this.keyOwners.get(key);
    if (ownerId === undefined) return false;
    const items = this.owners.get(ownerId)!;
    items.delete(key);
    this.keyOwners.delete(key);
    if (items.size === 0) this.owners.delete(ownerId);
    return true;
  }

  take(): { key: string; value: T } | undefined {
    const owners = this.owners.entries();
    let next = owners.next();
    if (next.done) return undefined;
    // Replenishing an empty queue must not give the previous owner two
    // consecutive turns when another owner is now waiting.
    if (next.value[0] === this.lastOwner && this.owners.size > 1) {
      next = owners.next();
    }
    const [ownerId, items] = next.value!;
    const [key, value] = items.entries().next().value!;
    items.delete(key);
    this.keyOwners.delete(key);
    this.owners.delete(ownerId);
    // Existing waiters stay ahead of both this owner and future arrivals.
    if (items.size > 0) this.owners.set(ownerId, items);
    this.lastOwner = ownerId;
    return { key, value };
  }
}

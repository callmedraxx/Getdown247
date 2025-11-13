import { BetRecord, BetStore, OpenBet } from "../types/bet";

export class BetInMemoryStore implements BetStore {
  // Map<credentialUsername, Map<ticketNumber, BetRecord>>
  private readonly store = new Map<string, Map<number, BetRecord>>();
  // Mutex locks per credential to prevent race conditions for the SAME credential
  // Different credentials can write concurrently - each credential has its own lock
  // This ensures: if credential A is saving ticket 123, another save for credential A waits
  // But credential B can save ticket 456 in parallel with credential A
  private readonly locks = new Map<string, Promise<unknown>>();

  async init(): Promise<void> {
    // nothing to initialize
  }

  async recordBetIfNew(
    credentialUsername: string,
    bet: OpenBet
  ): Promise<BetRecord | null> {
    // Get or create a lock for this credential
    let lock = this.locks.get(credentialUsername);
    if (!lock) {
      lock = Promise.resolve();
    }

    // Chain the operation onto the lock to ensure sequential execution
    const operation = lock.then(() => {
      const existingMap =
        this.store.get(credentialUsername) ?? new Map<number, BetRecord>();

      // Atomic check: if already exists, return null
      if (existingMap.has(bet.TicketNumber)) {
        return null;
      }

      // Atomic set: create and store the record
      const record: BetRecord = {
        credentialUsername,
        ticketNumber: bet.TicketNumber,
        bet,
        createdAt: new Date(),
      };

      existingMap.set(bet.TicketNumber, record);
      this.store.set(credentialUsername, existingMap);
      return record;
    });

    // Update the lock to point to this operation
    this.locks.set(credentialUsername, operation);

    try {
      return await operation;
    } catch (error) {
      // If this was the current lock, remove it on error
      if (this.locks.get(credentialUsername) === operation) {
        this.locks.delete(credentialUsername);
      }
      throw error;
    }
  }

  async deleteByCredential(credentialUsername: string): Promise<void> {
    // Wait for any pending operations on this credential
    const lock = this.locks.get(credentialUsername);
    if (lock) {
      await lock;
    }
    this.store.delete(credentialUsername);
    this.locks.delete(credentialUsername);
  }
}


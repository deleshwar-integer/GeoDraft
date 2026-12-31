/** The database cannot be reached. */
export class DatabaseUnavailable extends Error {}

/** A request that cannot be carried out, with the reason to show. */
export class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

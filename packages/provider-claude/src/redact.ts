/** Removes the secrets a turn knows from everything that is shown or stored. */
export class Redactor {
  readonly #secrets: string[] = [];

  add(secret: string | null): void {
    if (secret) this.#secrets.push(secret);
  }

  readonly clean = (text: string): string => this.#secrets.reduce((clean, secret) => clean.replaceAll(secret, '[removed]'), text);

  /** Like `clean`, for text that is still growing. `rest` could be the start of a secret and has to wait for more. */
  readonly split = (text: string): { ready: string; rest: string } => {
    const clean = this.clean(text);
    let held = 0;
    for (const secret of this.#secrets) {
      for (let length = Math.min(secret.length - 1, clean.length); length > held; length -= 1) {
        if (clean.endsWith(secret.slice(0, length))) held = length;
      }
    }
    return { ready: clean.slice(0, clean.length - held), rest: clean.slice(clean.length - held) };
  };
}

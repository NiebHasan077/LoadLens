// One definition per contract. Each builder below yields three things from
// the same object: the JSON schema sent to a provider as the output format,
// the TypeScript type (Infer<typeof contract>) and the shape check run on
// whatever comes back. The schemas stay inside the structured-outputs subset,
// so they hold no ranges, lengths or patterns: range, length and cross-field
// checks stay in each contract's own validation, after the shape check.
//
// A failed check throws a ContractError that names the path of the problem
// and never the value, because the value can be the student's own text and
// the message may reach the logs.

export type JsonSchema = { readonly [key: string]: unknown };

export type Contract<T> = {
  readonly schema: JsonSchema;
  /** Returns a checked copy of the value, or throws a ContractError. */
  readonly check: (value: unknown, path?: string) => T;
};

export type Infer<C> = C extends Contract<infer T> ? T : never;

export class ContractError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`${path || "output"} ${problem}`);
    this.name = "ContractError";
    this.path = path;
  }
}

function described(schema: Record<string, unknown>, description: string | undefined): JsonSchema {
  return description === undefined ? schema : { ...schema, description };
}

function childPath(path: string, key: string) {
  return path ? `${path}.${key}` : key;
}

export function string(description?: string): Contract<string> {
  return {
    schema: described({ type: "string" }, description),
    check(value, path = "") {
      if (typeof value !== "string") throw new ContractError(path, "must be a string");
      return value;
    },
  };
}

export function integer(description?: string): Contract<number> {
  return {
    schema: described({ type: "integer" }, description),
    check(value, path = "") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new ContractError(path, "must be an integer");
      }
      return value;
    },
  };
}

export function boolean(description?: string): Contract<boolean> {
  return {
    schema: described({ type: "boolean" }, description),
    check(value, path = "") {
      if (typeof value !== "boolean") throw new ContractError(path, "must be true or false");
      return value;
    },
  };
}

export function oneOf<const V extends readonly string[]>(
  values: V,
  description?: string,
): Contract<V[number]> {
  return {
    schema: described({ type: "string", enum: [...values] }, description),
    check(value, path = "") {
      if (typeof value !== "string" || !values.includes(value)) {
        throw new ContractError(path, `must be one of: ${values.join(", ")}`);
      }
      return value;
    },
  };
}

// A plain type becomes a type array, as the providers' own examples write it.
// Anything else, such as a list of allowed values, becomes anyOf with null.
export function nullable<T>(inner: Contract<T>, description?: string): Contract<T | null> {
  const keys = Object.keys(inner.schema).filter((key) => key !== "description");
  const plain = keys.length === 1 && typeof inner.schema.type === "string";
  return {
    schema: described(
      plain
        ? { type: [inner.schema.type, "null"] }
        : { anyOf: [inner.schema, { type: "null" }] },
      description ?? (plain ? (inner.schema.description as string | undefined) : undefined),
    ),
    check(value, path = "") {
      return value === null ? null : inner.check(value, path);
    },
  };
}

export function arrayOf<T>(items: Contract<T>, description?: string): Contract<T[]> {
  return {
    schema: described({ type: "array", items: items.schema }, description),
    check(value, path = "") {
      if (!Array.isArray(value)) throw new ContractError(path, "must be a list");
      return value.map((item, index) => items.check(item, `${path}[${index}]`));
    },
  };
}

// The first option that accepts the value decides its type. A value that no
// option accepts fails with one message rather than one per option.
export function anyOf<const O extends readonly Contract<unknown>[]>(
  options: O,
  description?: string,
): Contract<Infer<O[number]>> {
  return {
    schema: described({ anyOf: options.map((option) => option.schema) }, description),
    check(value, path = "") {
      for (const option of options) {
        try {
          return option.check(value, path) as Infer<O[number]>;
        } catch (error) {
          if (!(error instanceof ContractError)) throw error;
        }
      }
      throw new ContractError(path, "does not match any allowed type");
    },
  };
}

type Fields = Record<string, Contract<unknown>>;

const PRINTABLE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]{0,40}$/;

export type ObjectContract<F extends Fields> = Contract<{ [K in keyof F]: Infer<F[K]> }> & {
  /** The field names, in the order the schema lists them. */
  readonly keys: readonly (keyof F & string)[];
  /** Each field's own contract, to check one field's value on its own. */
  readonly fields: F;
};

// Structured outputs need every property required and no others allowed, so
// an object contract always says both, and its check enforces both.
export function object<F extends Fields>(fields: F, description?: string): ObjectContract<F> {
  const keys = Object.keys(fields) as (keyof F & string)[];
  return {
    keys,
    fields,
    schema: described(
      {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(keys.map((key) => [key, fields[key].schema])),
        required: [...keys],
      },
      description,
    ),
    check(value, path = "") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ContractError(path, "must be an object");
      }
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(fields, key)) continue;
        // An unknown key is untrusted text: name it only when it looks like
        // an identifier, so the message never carries free text.
        if (PRINTABLE_KEY.test(key)) {
          throw new ContractError(childPath(path, key), "is not part of the contract");
        }
        throw new ContractError(path, "has a property that is not part of the contract");
      }
      const checked: Record<string, unknown> = {};
      for (const key of keys) {
        if (!Object.hasOwn(value, key)) {
          throw new ContractError(childPath(path, key), "is missing");
        }
        checked[key] = fields[key].check(
          (value as Record<string, unknown>)[key],
          childPath(path, key),
        );
      }
      return checked as { [K in keyof F]: Infer<F[K]> };
    },
  };
}

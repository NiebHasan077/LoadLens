// Encrypts the links to students' Canvas calendars, which the database keeps
// (db/canvas-links.ts). Whoever has such a link can read that calendar, so a
// copy of the database must not be enough to use one. The key is a secret of
// the server, CANVAS_LINK_KEY.
//
// The id of the owner goes into the encryption too, though not into its result.
// So a link opens only for the owner it was sealed for, and one that somebody
// has changed or copied to another row opens for nobody.

const PLACEHOLDER = "replace_with_32_random_bytes";
const KEY_BYTES = 32;
/** The length that AES-GCM works best with. Each sealed link begins with its own, made at random. */
const IV_BYTES = 12;

type Environment = Readonly<Record<string, string | undefined>>;

function bytesOf(base64: string) {
  try {
    return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The key in CANVAS_LINK_KEY, or null when it holds none, and then nobody can connect a calendar. */
export async function canvasLinkKey(env: Environment): Promise<CryptoKey | null> {
  const setting = env.CANVAS_LINK_KEY?.trim();
  if (!setting || setting === PLACEHOLDER) return null;
  const bytes = bytesOf(setting);
  if (bytes?.length !== KEY_BYTES) {
    console.warn("CANVAS_LINK_KEY is no key, so nobody can connect a Canvas calendar", {
      expected: "32 bytes in base64",
    });
    return null;
  }
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function algorithm(iv: Uint8Array<ArrayBuffer>, ownerId: string) {
  return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(ownerId) };
}

/** The link as the database may hold it. */
export async function sealLink(link: string, ownerId: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(algorithm(iv, ownerId), key, new TextEncoder().encode(link));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed)));
}

/** The link that was sealed for this owner, or null when it does not open for them with this key. */
export async function openLink(sealed: string, ownerId: string, key: CryptoKey): Promise<string | null> {
  const bytes = bytesOf(sealed);
  if (!bytes) return null;
  try {
    const link = await crypto.subtle.decrypt(
      algorithm(bytes.slice(0, IV_BYTES), ownerId),
      key,
      bytes.slice(IV_BYTES),
    );
    return new TextDecoder().decode(link);
  } catch {
    return null;
  }
}

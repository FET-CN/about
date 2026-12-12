// Members' public keys: an OpenPGP key (parsed with openpgp.js) and SSH keys (authorized_keys lines).
// Used by the build (/~username.asc, .keys, the member page) and by Crafting (checks while editing).
import { createHash } from "node:crypto";
import { readKey } from "openpgp";

const PRIVATE_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/;
const SSH_TYPES = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
  "sk-ssh-ed25519@openssh.com",
  "sk-ecdsa-sha2-nistp256@openssh.com",
]);

/** Groups a hex fingerprint the way gpg prints it: 10 groups of 4, a wider gap in the middle. */
export const groupFingerprint = (hex) =>
  hex
    .toUpperCase()
    .match(/.{1,4}/g)
    .map((group, index, all) => (index === all.length / 2 ? ` ${group}` : group))
    .join(" ");

const CURVES = { ed25519: "Ed25519", ed25519Legacy: "Ed25519", ed448: "Ed448", curve25519: "Cv25519", curve25519Legacy: "Cv25519", nistP256: "P-256", nistP384: "P-384", nistP521: "P-521", secp256k1: "secp256k1", brainpoolP256r1: "Brainpool P-256" };
const algorithmName = (algorithm, curve, bits) => {
  if (/^rsa/.test(algorithm)) return `RSA ${bits}`;
  if (/^(eddsa|ed25519|ed448)/i.test(algorithm)) return CURVES[curve] ?? (algorithm === "ed448" ? "Ed448" : "Ed25519");
  if (algorithm === "ecdsa") return `ECDSA ${CURVES[curve] ?? curve}`;
  if (algorithm === "dsa") return `DSA ${bits}`;
  return [algorithm, CURVES[curve] ?? curve ?? bits].filter(Boolean).join(" ");
};

/**
 * Reads an ASCII-armored OpenPGP public key.
 * → { fingerprint, keyId, userIds, created, expires, algorithm, armored } or { error } (Chinese, for people).
 */
export async function describePgpKey(armored) {
  const text = String(armored ?? "").trim();
  if (!text) return { error: "没有内容。" };
  if (PRIVATE_BLOCK.test(text)) return { error: "这是私钥！不要贴在这里，换成公钥（gpg --armor --export 你的邮箱）。", private: true };
  if (!text.includes("-----BEGIN PGP PUBLIC KEY BLOCK-----")) return { error: "要贴 ASCII 格式的公钥：以 -----BEGIN PGP PUBLIC KEY BLOCK----- 开头。" };
  let key;
  try {
    key = await readKey({ armoredKey: text });
  } catch (problem) {
    return { error: `读不出这把公钥：${problem.message.replace(/^Error: /, "")}` };
  }
  if (key.isPrivate()) return { error: "这是私钥！不要贴在这里，换成公钥。", private: true };
  const expiration = await key.getExpirationTime().catch(() => null);
  const revoked = await key.isRevoked().catch(() => false);
  const { algorithm, curve, bits } = key.getAlgorithmInfo();
  return {
    fingerprint: key.getFingerprint().toUpperCase(),
    keyId: key.getKeyID().toHex().toUpperCase(),
    userIds: key.getUserIDs(),
    created: key.getCreationTime().toISOString(),
    expires: expiration instanceof Date ? expiration.toISOString() : null,
    revoked,
    algorithm: algorithmName(algorithm, curve, bits),
    // Normalised: one trailing newline, LF line endings.
    armored: `${text.replace(/\r\n?/g, "\n")}\n`,
  };
}

/** One authorized_keys line → { type, fingerprint ("SHA256:…"), comment, line } or { error }. */
export function describeSshKey(line) {
  const text = String(line ?? "").trim();
  if (!text) return { error: "没有内容。" };
  if (PRIVATE_BLOCK.test(text)) return { error: "这是私钥！换成 .pub 文件里的那一行。", private: true };
  const [type, data, ...comment] = text.split(/\s+/);
  if (!SSH_TYPES.has(type)) return { error: `不认识的密钥类型 ${type}，应该像 ssh-ed25519 AAAA… 这样开头。` };
  const blob = /^[A-Za-z0-9+/]+={0,3}$/.test(data ?? "") ? Buffer.from(data, "base64") : null;
  // The blob starts with the key type as a length-prefixed string; anything else is a damaged paste.
  const declared = blob && blob.length > 4 ? blob.subarray(4, 4 + blob.readUInt32BE(0)).toString("latin1") : null;
  if (declared !== type) return { error: "密钥内容不完整或被改动过，请重新复制 .pub 文件里的整行。" };
  const fingerprint = `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
  return { type, fingerprint, comment: comment.join(" ") || null, line: [type, data, ...comment].join(" ") };
}

/** A member's `sshKeys` field (array of lines, or one multi-line string) → described keys. */
export const sshKeyLines = (value) =>
  (Array.isArray(value) ? value : String(value ?? "").split("\n"))
    .map((line) => String(line).trim())
    .filter((line) => line && !line.startsWith("#"));

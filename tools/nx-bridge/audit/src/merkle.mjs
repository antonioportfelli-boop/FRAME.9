/**
 * RFC 6962 / RFC 9162 Merkle tree over entry digests.
 *
 * The hash chain proves order and integrity but proving that one entry is in the
 * log requires replaying the whole chain. A Merkle tree over the entry digests
 * gives O(log n) inclusion proofs against a single root, which is what receipt
 * proofs ship. Leaves and interior nodes are domain-separated (0x00 / 0x01) so a
 * leaf can never be confused with an interior node (second-preimage resistance).
 */
import { createHash } from 'node:crypto'
import { isHexDigest } from '../_common/receipt-digest.mjs'

const EMPTY_ROOT = createHash('sha256').update(Buffer.alloc(0)).digest('hex')

/** Hash of the empty tree (sha256 of the empty string). */
export const MERKLE_EMPTY_ROOT = EMPTY_ROOT

/** Leaf hash: sha256(0x00 || bytes(hexDigest)). */
export function leafHash(hexDigest) {
  return createHash('sha256').update(Buffer.from([0])).update(Buffer.from(hexDigest, 'hex')).digest('hex')
}

/** Interior node hash: sha256(0x01 || left || right). */
export function nodeHash(leftHex, rightHex) {
  return createHash('sha256')
    .update(Buffer.from([1]))
    .update(Buffer.from(leftHex, 'hex'))
    .update(Buffer.from(rightHex, 'hex'))
    .digest('hex')
}

/** Largest power of two strictly less than n (n >= 2). */
export function splitPoint(n) {
  let k = 1
  while (k * 2 < n) k *= 2
  return k
}

function mthHashed(hashedLeaves, lo, hi) {
  const n = hi - lo
  if (n === 0) return EMPTY_ROOT
  if (n === 1) return hashedLeaves[lo]
  const k = splitPoint(n)
  return nodeHash(mthHashed(hashedLeaves, lo, lo + k), mthHashed(hashedLeaves, lo + k, hi))
}

/** Merkle tree head over a list of hex digests. Returns null on bad input. */
export function merkleRoot(digests) {
  if (!Array.isArray(digests) || !digests.every(isHexDigest)) return null
  return mthHashed(digests.map(leafHash), 0, digests.length)
}

function pathHashed(hashedLeaves, m, lo, hi) {
  const n = hi - lo
  if (n <= 1) return []
  const k = splitPoint(n)
  if (m < k) return [...pathHashed(hashedLeaves, m, lo, lo + k), mthHashed(hashedLeaves, lo + k, hi)]
  return [...pathHashed(hashedLeaves, m - k, lo + k, hi), mthHashed(hashedLeaves, lo, lo + k)]
}

/**
 * Inclusion proof (audit path) for leaf `index` in the tree over `digests`.
 * Returns `{ ok, leafIndex, treeSize, path, root }`.
 */
export function inclusionProof(digests, index) {
  if (!Array.isArray(digests) || !digests.every(isHexDigest)) return Object.freeze({ ok: false })
  if (!Number.isSafeInteger(index) || index < 0 || index >= digests.length) return Object.freeze({ ok: false })
  const hashed = digests.map(leafHash)
  return Object.freeze({
    ok: true,
    leafIndex: index,
    treeSize: digests.length,
    path: Object.freeze(pathHashed(hashed, index, 0, hashed.length)),
    root: mthHashed(hashed, 0, hashed.length),
  })
}

/**
 * Verify an inclusion proof per RFC 9162 §2.1.3.2. Never throws.
 * `leaf` is the hex entry digest (it is leaf-hashed here).
 */
export function verifyInclusion({ leaf, leafIndex, treeSize, path, root }) {
  try {
    if (!isHexDigest(leaf) || !isHexDigest(root) || !Array.isArray(path) || !path.every(isHexDigest)) return false
    if (!Number.isSafeInteger(leafIndex) || !Number.isSafeInteger(treeSize)) return false
    if (leafIndex < 0 || leafIndex >= treeSize) return false
    let fn = leafIndex
    let sn = treeSize - 1
    let r = leafHash(leaf)
    for (const p of path) {
      if (sn === 0) return false
      if ((fn & 1) === 1 || fn === sn) {
        r = nodeHash(p, r)
        if ((fn & 1) === 0) {
          while ((fn & 1) === 0 && fn !== 0) {
            fn = Math.floor(fn / 2)
            sn = Math.floor(sn / 2)
          }
        }
      } else {
        r = nodeHash(r, p)
      }
      fn = Math.floor(fn / 2)
      sn = Math.floor(sn / 2)
    }
    return sn === 0 && r === root
  } catch {
    return false
  }
}

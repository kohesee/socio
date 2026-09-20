/**
 * Dense linear algebra, enough for the two decompositions this project needs:
 * a truncated SVD to build word vectors, and an orthogonal Procrustes solve to
 * align vector spaces across time windows.
 *
 * Written out rather than pulled from a library because the matrices involved
 * are small (a few thousand rows, 256 columns) and a numerical dependency that
 * ships a WASM blob is a worse trade than 300 lines of transparent arithmetic.
 *
 * Matrices are row-major `Float64Array`s carrying their own shape. Everything
 * here is deterministic given a seed; nothing allocates in an inner loop.
 */

export interface Matrix {
  rows: number;
  cols: number;
  data: Float64Array;
}

export function createMatrix(rows: number, cols: number, fill = 0): Matrix {
  const data = new Float64Array(rows * cols);
  if (fill !== 0) data.fill(fill);
  return { rows, cols, data };
}

export function getEntry(m: Matrix, r: number, c: number): number {
  return m.data[r * m.cols + c];
}

export function setEntry(m: Matrix, r: number, c: number, v: number): void {
  m.data[r * m.cols + c] = v;
}

/** Row `r` as a view-free copy. */
export function getRow(m: Matrix, r: number): Float64Array {
  return m.data.slice(r * m.cols, (r + 1) * m.cols);
}

/**
 * Deterministic PRNG (mulberry32).
 *
 * The randomised SVD below needs a Gaussian sketch. Seeding it means two runs
 * over the same corpus produce the same embedding space — without that, drift
 * scores would wobble between runs for reasons unrelated to the language.
 */
export function createRandom(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal via Box–Muller. */
function gaussian(rand: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function randomMatrix(rows: number, cols: number, seed: number): Matrix {
  const rand = createRandom(seed);
  const m = createMatrix(rows, cols);
  for (let i = 0; i < m.data.length; i++) m.data[i] = gaussian(rand);
  return m;
}

/** C = A · B */
export function multiply(a: Matrix, b: Matrix): Matrix {
  if (a.cols !== b.rows) {
    throw new Error(`multiply: shape mismatch ${a.rows}x${a.cols} · ${b.rows}x${b.cols}`);
  }
  const out = createMatrix(a.rows, b.cols);
  // ikj order: keeps the inner loop walking both B and C contiguously.
  for (let i = 0; i < a.rows; i++) {
    const aOff = i * a.cols;
    const cOff = i * b.cols;
    for (let k = 0; k < a.cols; k++) {
      const aik = a.data[aOff + k];
      if (aik === 0) continue;
      const bOff = k * b.cols;
      for (let j = 0; j < b.cols; j++) {
        out.data[cOff + j] += aik * b.data[bOff + j];
      }
    }
  }
  return out;
}

/** C = Aᵀ · B */
export function multiplyTransposeA(a: Matrix, b: Matrix): Matrix {
  if (a.rows !== b.rows) {
    throw new Error(`multiplyTransposeA: shape mismatch ${a.rows}x${a.cols}ᵀ · ${b.rows}x${b.cols}`);
  }
  const out = createMatrix(a.cols, b.cols);
  for (let k = 0; k < a.rows; k++) {
    const aOff = k * a.cols;
    const bOff = k * b.cols;
    for (let i = 0; i < a.cols; i++) {
      const aki = a.data[aOff + i];
      if (aki === 0) continue;
      const cOff = i * b.cols;
      for (let j = 0; j < b.cols; j++) {
        out.data[cOff + j] += aki * b.data[bOff + j];
      }
    }
  }
  return out;
}

export function transpose(a: Matrix): Matrix {
  const out = createMatrix(a.cols, a.rows);
  for (let i = 0; i < a.rows; i++) {
    for (let j = 0; j < a.cols; j++) {
      out.data[j * a.rows + i] = a.data[i * a.cols + j];
    }
  }
  return out;
}

/**
 * Orthonormalise columns in place, by modified Gram-Schmidt.
 *
 * Modified rather than classical: classical Gram-Schmidt loses orthogonality
 * badly on near-dependent columns, which the sketch matrices here routinely are
 * after a power iteration.
 */
export function orthonormalize(m: Matrix): Matrix {
  const { rows, cols } = m;
  for (let j = 0; j < cols; j++) {
    // Subtract the projection onto every previously fixed column.
    for (let k = 0; k < j; k++) {
      let dot = 0;
      for (let i = 0; i < rows; i++) dot += m.data[i * cols + j] * m.data[i * cols + k];
      for (let i = 0; i < rows; i++) m.data[i * cols + j] -= dot * m.data[i * cols + k];
    }

    let norm = 0;
    for (let i = 0; i < rows; i++) norm += m.data[i * cols + j] ** 2;
    norm = Math.sqrt(norm);

    if (norm < 1e-10) {
      // Column collapsed into the span of its predecessors. Zero it rather than
      // dividing by ~0 and filling the basis with NaN.
      for (let i = 0; i < rows; i++) m.data[i * cols + j] = 0;
    } else {
      for (let i = 0; i < rows; i++) m.data[i * cols + j] /= norm;
    }
  }
  return m;
}

export interface Eigen {
  /** Eigenvalues, descending. */
  values: Float64Array;
  /** Eigenvectors as columns, ordered to match `values`. */
  vectors: Matrix;
}

/**
 * Symmetric eigendecomposition by cyclic Jacobi rotation.
 *
 * O(n³) per sweep and only used on matrices of size (k+oversampling), which is
 * a few hundred at most. Jacobi is chosen over QR iteration for its
 * unconditional stability on symmetric input and for how short it is.
 */
export function symmetricEigen(input: Matrix, maxSweeps = 60, tolerance = 1e-10): Eigen {
  const n = input.rows;
  if (n !== input.cols) throw new Error("symmetricEigen: matrix must be square");

  const a = createMatrix(n, n);
  a.data.set(input.data);

  // V accumulates the rotations; its columns are the eigenvectors.
  const v = createMatrix(n, n);
  for (let i = 0; i < n; i++) v.data[i * n + i] = 1;

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    // Off-diagonal magnitude: the quantity Jacobi drives to zero.
    let off = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) off += a.data[i * n + j] ** 2;
    }
    if (Math.sqrt(2 * off) < tolerance) break;

    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a.data[p * n + q];
        if (Math.abs(apq) < tolerance) continue;

        const app = a.data[p * n + p];
        const aqq = a.data[q * n + q];

        // Rotation angle that annihilates a[p][q].
        const theta = (aqq - app) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;

        for (let k = 0; k < n; k++) {
          const akp = a.data[k * n + p];
          const akq = a.data[k * n + q];
          a.data[k * n + p] = c * akp - s * akq;
          a.data[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a.data[p * n + k];
          const aqk = a.data[q * n + k];
          a.data[p * n + k] = c * apk - s * aqk;
          a.data[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v.data[k * n + p];
          const vkq = v.data[k * n + q];
          v.data[k * n + p] = c * vkp - s * vkq;
          v.data[k * n + q] = s * vkp + c * vkq;
        }
      }
    }
  }

  // Sort eigenpairs by descending eigenvalue.
  const order = Array.from({ length: n }, (_, i) => i)
    .sort((x, y) => a.data[y * n + y] - a.data[x * n + x]);

  const values = new Float64Array(n);
  const vectors = createMatrix(n, n);
  for (let rank = 0; rank < n; rank++) {
    const src = order[rank];
    values[rank] = a.data[src * n + src];
    for (let i = 0; i < n; i++) vectors.data[i * n + rank] = v.data[i * n + src];
  }

  return { values, vectors };
}

export interface Svd {
  /** Left singular vectors, m × k. */
  u: Matrix;
  /** Singular values, descending, length k. */
  s: Float64Array;
  /** Right singular vectors, n × k. */
  v: Matrix;
}

/**
 * Thin SVD of a small matrix, via the eigendecomposition of AᵀA.
 *
 * Squaring the matrix costs accuracy on the smallest singular values — for a
 * condition number κ, this route gives about half the digits a bidiagonal
 * solver would. That is acceptable here: it runs only on the tiny d×d matrix
 * inside the Procrustes solve, where the singular values are all O(1), and the
 * output is used to build a rotation rather than to invert anything.
 */
export function smallSvd(a: Matrix): Svd {
  const ata = multiplyTransposeA(a, a); // n × n
  const { values, vectors } = symmetricEigen(ata);

  const k = Math.min(a.rows, a.cols);
  const s = new Float64Array(k);
  for (let i = 0; i < k; i++) s[i] = Math.sqrt(Math.max(0, values[i]));

  // V is the first k eigenvectors of AᵀA.
  const v = createMatrix(a.cols, k);
  for (let i = 0; i < a.cols; i++) {
    for (let j = 0; j < k; j++) v.data[i * k + j] = vectors.data[i * vectors.cols + j];
  }

  // U = A·V·Σ⁻¹, column by column.
  const av = multiply(a, v); // m × k
  const u = createMatrix(a.rows, k);
  for (let j = 0; j < k; j++) {
    const sigma = s[j];
    if (sigma < 1e-12) continue; // leave the column zero; that direction is null
    for (let i = 0; i < a.rows; i++) {
      u.data[i * k + j] = av.data[i * k + j] / sigma;
    }
  }

  return { u, s, v };
}

/**
 * Randomised truncated SVD (Halko, Martinsson & Tropp, 2011).
 *
 * Finds the top-k singular triplets of a large sparse-ish matrix in a couple of
 * passes instead of decomposing the whole thing. `powerIterations` sharpens the
 * separation between the retained and discarded spectrum — PPMI matrices have a
 * slowly decaying tail, so 2 is the floor for a usable basis here.
 */
export function randomizedSvd(
  a: Matrix,
  k: number,
  options: { oversampling?: number; powerIterations?: number; seed?: number } = {},
): Svd {
  const { oversampling = 10, powerIterations = 2, seed = 42 } = options;

  const rank = Math.min(k, a.rows, a.cols);
  const sketchWidth = Math.min(rank + oversampling, a.cols);

  // 1 · Sketch the column space.
  let y = multiply(a, randomMatrix(a.cols, sketchWidth, seed)); // m × sketchWidth
  orthonormalize(y);

  // 2 · Power iterations, re-orthonormalising each time to hold off round-off.
  for (let i = 0; i < powerIterations; i++) {
    const z = multiplyTransposeA(a, y);   // n × sketchWidth
    orthonormalize(z);
    y = multiply(a, z);                   // m × sketchWidth
    orthonormalize(y);
  }

  // 3 · Project A onto the basis and decompose the small result.
  const b = multiplyTransposeA(y, a);     // sketchWidth × n
  const bt = transpose(b);                // n × sketchWidth
  const small = smallSvd(bt);             // gives V·Σ·Uᵀ of Bᵀ

  // Bᵀ = small.u · Σ · small.vᵀ  ⟹  B = small.v · Σ · small.uᵀ
  // A ≈ Y·B = (Y · small.v) · Σ · small.uᵀ
  const uFull = multiply(y, small.v);     // m × sketchWidth

  const u = createMatrix(a.rows, rank);
  for (let i = 0; i < a.rows; i++) {
    for (let j = 0; j < rank; j++) u.data[i * rank + j] = uFull.data[i * uFull.cols + j];
  }

  const v = createMatrix(a.cols, rank);
  for (let i = 0; i < a.cols; i++) {
    for (let j = 0; j < rank; j++) v.data[i * rank + j] = small.u.data[i * small.u.cols + j];
  }

  const s = new Float64Array(rank);
  for (let i = 0; i < rank; i++) s[i] = small.s[i];

  return { u, s, v };
}

/**
 * Orthogonal Procrustes: the rotation R minimising ‖A·R − B‖_F over orthogonal R.
 *
 * This is the step that makes diachronic embeddings comparable at all. Each
 * time window is factorised independently, so its axes come out in an arbitrary
 * orientation; without aligning them, every word would appear to have "moved"
 * by an amount determined by the SVD's arbitrary sign and rotation choices
 * rather than by anything in the language.
 *
 * Solution: R = U·Vᵀ where U·Σ·Vᵀ = SVD(Aᵀ·B).
 */
export function orthogonalProcrustes(a: Matrix, b: Matrix): Matrix {
  if (a.rows !== b.rows || a.cols !== b.cols) {
    throw new Error("orthogonalProcrustes: matrices must have identical shape");
  }
  const m = multiplyTransposeA(a, b); // d × d
  const { u, v } = smallSvd(m);
  return multiply(u, transpose(v));
}

/** Cosine similarity between two equal-length dense vectors. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom < 1e-12 ? 0 : dot / denom;
}

/** Cosine distance in [0, 2]. */
export function cosineDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return 1 - cosine(a, b);
}

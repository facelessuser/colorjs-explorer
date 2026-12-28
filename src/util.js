// Small things that everything uses

export const TAU = Math.PI * 2
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
export const lerp = (a, b, t) => a + (b - a) * t
export const mixed = (a, b, t) => a.map((v, i) => lerp(v, b[i], t))
export const range = (start, stop, step = 1) =>
  Array.from({length: Math.max(0, Math.ceil((stop - start) / step))}, (_, i) => start + i * step)
export const sum = values => values.reduce((a, b) => a + b, 0)
export const pairwise = values => values.slice(1).map((v, i) => [values[i], v])
export const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
export const finite = values => values.every(Number.isFinite)
export const multiply = (matrix, v) => matrix.map(row => sum(row.map((n, i) => n * v[i])))
export const transpose = matrix => matrix[0].map((_, i) => matrix.map(row => row[i]))
// A number as short as possible
export const brief = (v, digits = 6) => String(Number(Number(v).toPrecision(digits)))

export function memo(f, size = 64) {
  // Remember the most recent answers of a function that is given plain values
  const known = new Map()
  return (...args) => {
    const key = JSON.stringify(args)
    if (!known.has(key)) {
      known.set(key, f(...args))
      if (known.size > size) {
        known.delete(known.keys().next().value)
      }
    }
    return known.get(key)
  }
}

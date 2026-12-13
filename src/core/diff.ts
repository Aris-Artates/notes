export type Line = { kind: 'same' | 'add' | 'cut'; text: string }

/** Line differences from `a` to `b`: longest common subsequence, after setting aside what both share at the ends. */
export function diffLines(a: string, b: string): Line[] {
  const x = a.split('\n')
  const y = b.split('\n')
  let head = 0
  while (head < x.length && head < y.length && x[head] === y[head]) head++
  let tail = 0
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++
  const p = x.slice(head, x.length - tail)
  const q = y.slice(head, y.length - tail)
  const out: Line[] = x.slice(0, head).map((text) => ({ kind: 'same', text }))
  if (p.length * q.length > 1_000_000) {
    out.push(...p.map((text): Line => ({ kind: 'cut', text })), ...q.map((text): Line => ({ kind: 'add', text })))
  } else {
    const len = Array.from({ length: p.length + 1 }, () => new Uint32Array(q.length + 1))
    for (let i = p.length - 1; i >= 0; i--) {
      for (let j = q.length - 1; j >= 0; j--) len[i][j] = p[i] === q[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1])
    }
    let i = 0
    let j = 0
    while (i < p.length || j < q.length) {
      if (i < p.length && j < q.length && p[i] === q[j]) {
        out.push({ kind: 'same', text: p[i++] })
        j++
      } else if (i < p.length && (j === q.length || len[i + 1][j] >= len[i][j + 1])) out.push({ kind: 'cut', text: p[i++] })
      else out.push({ kind: 'add', text: q[j++] })
    }
  }
  out.push(...x.slice(x.length - tail).map((text): Line => ({ kind: 'same', text })))
  return out
}

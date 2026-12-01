/**
 * The road of rewards on «Premios»: one stop per reward, evenly spaced (a 150 and a 1.000 never
 * crowd each other), and the balance filling it stop by stop. Pure.
 */

/** How much of the road the balance has filled, 0 to 1. `costs` ascending. Between two stops it fills in proportion. */
export function roadFill(balance: number, costs: readonly number[]): number {
  const n = costs.length;
  if (n === 0) return 0;
  let previous = 0;
  for (let index = 0; index < n; index += 1) {
    const cost = costs[index]!;
    if (balance < cost) {
      const within = cost > previous ? (Math.max(balance, previous) - previous) / (cost - previous) : 0;
      return (index + within) / n;
    }
    previous = cost;
  }
  return 1;
}

/** Where stop `index` of `n` sits on the road, 0 to 1. */
export function stopAt(index: number, n: number): number {
  return n === 0 ? 0 : (index + 1) / n;
}

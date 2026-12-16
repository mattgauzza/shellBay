/** Stands where rows will be while they are read. It waits a moment before it shows, so that quick answers do not flicker. */
export function Skeleton({ label, rows = 6, two = true, title = true }: { label: string; rows?: number; /** Each row has a second line. */ two?: boolean; title?: boolean }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {title && <i style={{ width: 64 }} />}
      {Array.from({ length: rows }, (_, n) => <div key={n}><i style={{ width: `${[58, 44, 66, 50, 72, 40][n % 6]}%` }} />{two && <i style={{ width: `${[76, 62, 84, 70, 56, 80][n % 6]}%` }} />}</div>)}
    </div>
  )
}

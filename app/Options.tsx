/** The choices of a select: each value that LoadLens stores, by the words for it. */
export function Options({ labels }: { labels: Readonly<Record<string, string>> }) {
  return Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}

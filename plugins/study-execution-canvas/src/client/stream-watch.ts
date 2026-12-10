/** Track one displayed running turn. Elapsed-time labels never count as content. */
export function streamWatch() {
  let signature: string | undefined
  let since = 0
  return (running: boolean, connected: boolean, progress: string, now: number) => {
    if (!running || signature !== progress) {
      signature = running ? progress : undefined
      since = now
    }
    return running && (!connected || now - since >= 90_000)
  }
}

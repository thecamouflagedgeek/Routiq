/** Where a JPEG was taken, read from its EXIF block. Null when it does not say. */
export function readGps(buffer: ArrayBuffer): { lat: number; lon: number } | null {
  try {
    const view = new DataView(buffer)
    if (view.getUint16(0) !== 0xffd8) return null
    let at = 2
    while (at + 4 < view.byteLength) {
      const marker = view.getUint16(at)
      const size = view.getUint16(at + 2)
      if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966) return fromTiff(view, at + 10)
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null
      at += 2 + size
    }
  } catch {
    /* cut short or damaged */
  }
  return null
}

function fromTiff(view: DataView, tiff: number) {
  const little = view.getUint16(tiff) === 0x4949
  const u16 = (o: number) => view.getUint16(tiff + o, little)
  const u32 = (o: number) => view.getUint32(tiff + o, little)
  const entries = (dir: number) => {
    const found = new Map<number, number>()
    for (let i = 0; i < u16(dir); i++) found.set(u16(dir + 2 + i * 12), dir + 2 + i * 12 + 8)
    return found
  }
  const gpsAt = entries(u32(4)).get(0x8825)
  if (gpsAt === undefined) return null
  const gps = entries(u32(gpsAt))
  const read = (ref: number, value: number, negative: string) => {
    const refAt = gps.get(ref)
    const valueAt = gps.get(value)
    if (refAt === undefined || valueAt === undefined) return NaN
    const o = u32(valueAt)
    const part = (i: number) => u32(o + i * 8) / u32(o + i * 8 + 4)
    const degrees = part(0) + part(1) / 60 + part(2) / 3600
    return String.fromCharCode(view.getUint8(tiff + refAt)) === negative ? -degrees : degrees
  }
  const lat = read(1, 2, 'S')
  const lon = read(3, 4, 'W')
  const valid = Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0)
  return valid ? { lat, lon } : null
}

import { useEffect, useState } from 'react'
import { readGps } from '../lib/exif'
import { getPhotoBlob } from './memoryStore'

/** A photo that has been chosen but not saved yet. */
export interface PhotoDraft {
  id: string
  full: Blob
  thumb: Blob
  lat: number | null
  lon: number | null
}

export const MAX_PHOTOS = 12
const FULL_PX = 1600
const THUMB_PX = 360

async function scaled(image: ImageBitmap, longest: number, quality: number): Promise<Blob> {
  const ratio = Math.min(1, longest / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * ratio))
  canvas.height = Math.max(1, Math.round(image.height * ratio))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('encode failed'))), 'image/jpeg', quality))
}

/** Shrink a photo for keeping. Redrawing it also removes everything hidden in the file. */
export async function preparePhoto(file: File): Promise<PhotoDraft> {
  const gps = readGps(await file.slice(0, 262144).arrayBuffer())
  const image = await createImageBitmap(file)
  try {
    const [full, thumb] = await Promise.all([scaled(image, FULL_PX, 0.82), scaled(image, THUMB_PX, 0.78)])
    return { id: crypto.randomUUID(), full, thumb, lat: gps?.lat ?? null, lon: gps?.lon ?? null }
  } finally {
    image.close()
  }
}

const urls = new Map<string, string>()

/** A link to a stored photo, or null until it has loaded. */
export function usePhotoUrl(id: string | null, size: 'thumb' | 'full' = 'thumb'): string | null {
  const key = `${size}:${id}`
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null)
  useEffect(() => {
    if (!id || urls.has(key)) return
    let live = true
    void getPhotoBlob(id, size).then(blob => {
      if (!blob || !live) return
      const url = urls.get(key) ?? URL.createObjectURL(blob)
      urls.set(key, url)
      setLoaded({ key, url })
    })
    return () => { live = false }
  }, [id, key, size])
  if (!id) return null
  return urls.get(key) ?? (loaded?.key === key ? loaded.url : null)
}

/**
 * Driving avatars. Each vehicle is a local sprite sheet of 24 views, one every
 * 15 degrees, plus a matching sheet of only its painted parts to recolour.
 */
export type AvatarId = 'arrow' | 'motorcycle' | 'scooter' | 'car' | 'suv' | 'auto'

export interface Avatar {
  id: AvatarId
  color: string
}

export const AVATARS: { id: AvatarId; label: string }[] = [
  { id: 'arrow', label: 'Arrow' },
  { id: 'motorcycle', label: 'Motorcycle' },
  { id: 'scooter', label: 'Scooter' },
  { id: 'car', label: 'Car' },
  { id: 'suv', label: 'SUV' },
  { id: 'auto', label: 'Auto rickshaw' },
]

export const AVATAR_COLORS: { value: string; label: string }[] = [
  { value: '#2563eb', label: 'Routiq blue' },
  { value: '#ffffff', label: 'Glacier white' },
  { value: '#23262d', label: 'Midnight black' },
  { value: '#7f95a3', label: 'Storm grey' },
  { value: '#f6404f', label: 'Signal red' },
  { value: '#ffd21a', label: 'Taxi yellow' },
  { value: '#0d8a94', label: 'Deep teal' },
  { value: '#b545b8', label: 'Orchid purple' },
]

export const DEFAULT_AVATAR: Avatar = { id: 'arrow', color: '#2563eb' }

const KEY = 'routiq.avatar'
const FRAME = 160
const COLUMNS = 6
export const FRAMES = 24

export function loadAvatar(): Avatar {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Avatar | null
    if (saved && AVATARS.some(a => a.id === saved.id) && AVATAR_COLORS.some(c => c.value === saved.color)) return saved
  } catch {
    /* unreadable: use the default */
  }
  return DEFAULT_AVATAR
}

export function saveAvatar(avatar: Avatar): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(avatar))
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
}

const images = new Map<string, Promise<HTMLImageElement>>()

function image(name: string): Promise<HTMLImageElement> {
  let loading = images.get(name)
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => {
        images.delete(name) // allow another try once back online
        reject(new Error(`Could not load ${name}`))
      }
      img.src = `${import.meta.env.BASE_URL}vehicles/${name}.webp`
    })
    images.set(name, loading)
  }
  return loading
}

const sheets = new Map<string, HTMLCanvasElement>()

/** The sheet with its painted parts in this colour, shading kept. */
async function tinted({ id, color }: Avatar): Promise<HTMLCanvasElement> {
  const key = `${id}${color}`
  const ready = sheets.get(key)
  if (ready) return ready
  const [base, paint] = await Promise.all([image(id), image(`${id}-paint`)])
  const layer = document.createElement('canvas')
  layer.width = base.width
  layer.height = base.height
  const brush = layer.getContext('2d')!
  brush.drawImage(paint, 0, 0)
  brush.globalCompositeOperation = 'multiply'
  brush.fillStyle = color
  brush.fillRect(0, 0, layer.width, layer.height)
  brush.globalCompositeOperation = 'destination-in'
  brush.drawImage(paint, 0, 0)

  const sheet = document.createElement('canvas')
  sheet.width = base.width
  sheet.height = base.height
  const out = sheet.getContext('2d')!
  out.drawImage(base, 0, 0)
  out.drawImage(layer, 0, 0)
  // A handful of colours times vehicles; keep only the recent ones.
  if (sheets.size > 8) sheets.delete(sheets.keys().next().value!)
  sheets.set(key, sheet)
  return sheet
}

function shade(hex: string, by: number): string {
  const n = parseInt(hex.slice(1), 16)
  const part = (shift: number) => Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * by)))
  return `rgb(${part(16)}, ${part(8)}, ${part(0)})`
}

function isLight(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16)
  return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 165
}

/** A disc lying on the road with an arrow on it. `heading` is relative to the view. */
function drawArrow(ctx: CanvasRenderingContext2D, color: string, heading: number, tilt: number) {
  const c = FRAME / 2
  const squash = Math.cos((tilt * Math.PI) / 180)
  const disc = (y: number, r: number, fill: string) => {
    ctx.beginPath()
    ctx.ellipse(c, y, r, r * squash, 0, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
  }
  const lift = 7 * Math.sin((tilt * Math.PI) / 180)
  ctx.save()
  ctx.filter = 'blur(5px)'
  disc(c + 8 + lift, 48, 'rgba(0,0,0,.45)')
  ctx.restore()
  disc(c + lift, 48, shade(color === '#ffffff' ? '#c3ccd8' : color, 0.62))
  disc(c, 48, '#ffffff')
  disc(c, 41, color)
  ctx.save()
  ctx.translate(c, c)
  ctx.scale(1, squash)
  ctx.rotate((heading * Math.PI) / 180)
  ctx.beginPath()
  ctx.moveTo(0, -28)
  ctx.lineTo(21, 21)
  ctx.lineTo(0, 11)
  ctx.lineTo(-21, 21)
  ctx.closePath()
  ctx.fillStyle = isLight(color) ? '#14213a' : '#ffffff'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 5
  ctx.strokeStyle = ctx.fillStyle
  ctx.stroke()
  ctx.fill()
  ctx.restore()
}

/** Prepares an avatar and returns how to draw it at any heading. */
export async function avatarPainter(avatar: Avatar): Promise<
  (canvas: HTMLCanvasElement, heading: number, tilt: number) => void
> {
  const sheet = avatar.id === 'arrow' ? null : await tinted(avatar)
  return (canvas, heading, tilt) => {
    if (canvas.width !== FRAME) canvas.width = canvas.height = FRAME
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, FRAME, FRAME)
    const turn = ((heading % 360) + 360) % 360
    if (!sheet) {
      drawArrow(ctx, avatar.color, turn, tilt)
      return
    }
    const frame = Math.round(turn / (360 / FRAMES)) % FRAMES
    ctx.drawImage(
      sheet,
      (frame % COLUMNS) * FRAME, Math.floor(frame / COLUMNS) * FRAME, FRAME, FRAME,
      0, 0, FRAME, FRAME,
    )
  }
}

import { useId } from 'react'

export function Field({ label, optional, value, onChange, multiline, maxLength, placeholder }: {
  label: string
  optional?: boolean
  value: string
  onChange: (value: string) => void
  multiline?: boolean
  maxLength?: number
  placeholder?: string
}) {
  const id = useId()
  const props = {
    id, value, maxLength, placeholder, className: 'field w-full',
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  }
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-semibold">
        {label} {optional && <span className="font-normal" style={{ color: 'var(--text-3)' }}>(optional)</span>}
      </label>
      {multiline ? <textarea rows={3} {...props} /> : <input autoComplete="off" {...props} />}
    </div>
  )
}

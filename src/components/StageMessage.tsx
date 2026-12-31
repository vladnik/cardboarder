import { cn } from '@/lib/utils'
import type { ComponentProps } from 'react'

/** Centred message over the stage that lets pointer events through to the view. */
export function StageMessage({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0 grid place-items-center text-xl font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

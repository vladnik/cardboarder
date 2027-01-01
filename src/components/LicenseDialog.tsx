import { X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import licenseText from '../../LICENSE?raw'
import { Button } from '@/components/ui/button'

export function LicenseFooter() {
  return (
    <footer className="mt-auto border-t pt-4 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <span>PolyForm Noncommercial 1.0.0</span>
        <Dialog.Root>
          <Dialog.Trigger asChild>
            <button
              type="button"
              className="cursor-pointer font-medium text-foreground/80 underline-offset-4 hover:text-foreground hover:underline"
            >
              License
            </button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs" />
            <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border bg-background p-6 text-foreground shadow-xl">
              <div className="flex items-start justify-between gap-4">
                <div className="grid gap-1">
                  <Dialog.Title className="text-base font-semibold">License</Dialog.Title>
                  <Dialog.Description className="text-xs text-muted-foreground">
                    Free for personal and noncommercial use. For commercial licensing, contact{' '}
                    <a
                      href="mailto:Volodymyr.UA@gmail.com"
                      className="text-foreground underline underline-offset-4"
                    >
                      Volodymyr.UA@gmail.com
                    </a>
                    .
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label="Close license">
                    <X className="size-4" />
                  </Button>
                </Dialog.Close>
              </div>
              <pre className="min-h-0 flex-1 overflow-y-auto rounded-md border bg-muted/40 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                {licenseText.trim()}
              </pre>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </footer>
  )
}

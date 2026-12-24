import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";

export interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The list of keyboard shortcuts, opened with `?` or from the palette. */
export default function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-2xl">
        <div className="border-b border-border-soft px-5 py-4 pr-12">
          <DialogTitle className="text-sm">Keyboard shortcuts</DialogTitle>
          <DialogDescription className="mt-1.5 text-xs">
            They stand down while you type in a field.
          </DialogDescription>
        </div>
        <div className="grid gap-x-8 gap-y-5 px-5 py-4 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map(({ title, shortcuts }) => (
            <section key={title} aria-label={title}>
              <h3 className="mb-1.5 text-micro font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </h3>
              <dl>
                {shortcuts.map(({ keys, label }) => (
                  <div key={label} className="flex items-baseline justify-between gap-4 py-1">
                    <dt className="text-xs text-foreground">{label}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {keys.map((key) => (
                        <kbd
                          key={key}
                          className="min-w-5 rounded border border-border bg-foreground/[0.04] px-1.5 py-0.5 text-center font-sans text-micro font-medium text-foreground"
                        >
                          {key}
                        </kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { focusHeading } from "@/lib/focusHeading";

interface ModalProps {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  busy?: boolean;
}

// REQ-UX-004
export function Modal({ title, description, onClose, children, className, busy }: ModalProps) {
  const opener = useRef<HTMLElement | null>(null);

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          className={cn(
            "fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-xl border bg-background p-5 shadow-lg focus:outline-none sm:p-6",
            className,
          )}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
              ? document.activeElement
              : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current?.getClientRects().length) opener.current.focus();
            else focusHeading();
          }}
        >
          <div className="mb-5 pr-9">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">{description}</Dialog.Description>
          </div>
          <Dialog.Close
            aria-label="Close dialog"
            disabled={busy}
            className="absolute right-4 top-4 rounded p-2 text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2"
          >
            <X aria-hidden="true" className="size-4" />
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

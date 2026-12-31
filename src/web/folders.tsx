import { ArrowUp, ChevronRight, Folder, FolderGit2, House, LoaderCircle } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import type { FolderListing } from '../shared/types.ts';
import { api } from './client.ts';

// Picks a folder of this computer by walking to it, since a browser never tells a page where a
// folder is. The path can also be typed or pasted. `onPick` adds the folder that is open; what it
// throws is shown here, and the dialog stays.
export function FolderPicker(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  text: string;
  // What the button says for the folder named.
  action: (name: string) => string;
  onPick: (path: string) => Promise<unknown>;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const go = useCallback(async (path?: string) => {
    setError('');
    try {
      const found = await api<FolderListing>(
        'GET',
        `/api/folders${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      );
      setListing(found);
      setTyped(found.path);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  // Opens where it was left, or at the home folder.
  const { open } = props;
  const at = listing?.path;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it opens
  useEffect(() => {
    if (open) void go(at);
  }, [open, go]);

  const pick = async () => {
    if (!listing) return;
    setBusy(true);
    setError('');
    try {
      await props.onPick(listing.path);
      props.onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const name = listing ? (listing.path.split('/').filter(Boolean).at(-1) ?? '/') : '';

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex max-h-[min(40rem,90dvh)] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.text}</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-1.5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void go(typed);
          }}
        >
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            title="Home folder"
            aria-label="Home folder"
            onClick={() => go()}
          >
            <House />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            title="Up one folder"
            aria-label="Up one folder"
            disabled={!listing?.parent}
            onClick={() => go(listing?.parent ?? undefined)}
          >
            <ArrowUp />
          </Button>
          <input
            aria-label="Folder path"
            title="Type or paste a path, then press Enter"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-input bg-card/80 px-2.5 py-1 font-mono text-xs"
          />
        </form>
        <ul
          aria-label="Folders"
          className="min-h-40 flex-1 divide-y overflow-auto rounded-lg border bg-card/60 text-sm"
        >
          {!listing && !error && (
            <li className="flex items-center gap-2 p-3 text-muted-foreground">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              Reading the folder…
            </li>
          )}
          {listing?.folders.length === 0 && (
            <li className="p-3 text-muted-foreground">No folders in here.</li>
          )}
          {listing?.folders.map((folder) => (
            <li key={folder.path}>
              <button
                type="button"
                onClick={() => go(folder.path)}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
              >
                {folder.repo ? (
                  <FolderGit2 size={15} className="shrink-0 text-primary" aria-hidden />
                ) : (
                  <Folder size={15} className="shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {folder.repo && <span className="shrink-0 text-xs text-muted-foreground">git repo</span>}
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={!listing || busy} onClick={pick}>
            {listing?.repo && <FolderGit2 aria-hidden />}
            {props.action(name)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

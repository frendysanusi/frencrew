import { create } from 'zustand';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.tsx';

type Question = { title: string; text?: string; action: string; destructive?: boolean };
// `asked` stays after it is answered, so the dialog keeps its words while it fades out.
const useAsked = create<{ asked: (Question & { answer: (yes: boolean) => void }) | null; open: boolean }>(
  () => ({ asked: null, open: false }),
);

// Asks before something that cannot be taken back. Resolves to whether it was confirmed.
export const confirmAction = (question: Question) =>
  new Promise<boolean>((answer) => useAsked.setState({ asked: { ...question, answer }, open: true }));

// Shows what `confirmAction` asks. One, at the top of the app.
export function ConfirmHost() {
  const { asked, open } = useAsked();
  const answer = (yes: boolean) => {
    asked?.answer(yes);
    useAsked.setState({ open: false });
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{asked?.title}</AlertDialogTitle>
          {asked?.text && <AlertDialogDescription>{asked.text}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={asked?.destructive ? 'destructive' : 'default'}
            onClick={() => answer(true)}
          >
            {asked?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

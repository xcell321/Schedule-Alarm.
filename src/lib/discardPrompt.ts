// R7-W9: one shared discard-confirmation prompt for every back path —
// the Settings hardware Back, the Detail and Upload header Backs, and
// the guarded hardware-Back paths on Detail and Upload. Before this,
// each screen owned its own Alert with its own copy, Settings had no
// hardware-Back guard at all, and iOS has no hardware Back, so the
// prompt never appeared on Detail/Upload there. Every back path now
// funnels through here, so the prompt copy stays identical everywhere.
//
// The Alert itself is device-checked, not node-tested: `react-native`
// ships a Flow-typed entry point the node loader cannot parse, so the
// module is loaded lazily inside the function (same pattern as
// `notifications.ts`), and the node test pins only the pure decision
// helper below. On device Metro resolves the same module; behaviour
// there is unchanged.

/** Pure decision: a back press prompts exactly when there are unsaved edits. */
export function shouldPromptDiscard(dirty: boolean): boolean {
  return dirty;
}

/**
 * R7-W9: the single discard prompt. The caller passes its dirty flag
 * and the helper decides: clean goes straight to `onDiscard`, dirty
 * shows `Alert.alert` and only discards when the user taps "Discard".
 */
export function requestDiscardConfirmation(dirty: boolean, onDiscard: () => void): void {
  if (!shouldPromptDiscard(dirty)) {
    onDiscard();
    return;
  }
  void import('react-native').then(({ Alert }) => {
    Alert.alert('Discard changes?', 'Your unsaved changes will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onDiscard },
    ]);
  });
}

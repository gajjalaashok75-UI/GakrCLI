import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from '../../ink.js';
import type { CommandResultDisplay } from '../../commands.js';
import { DesktopHandoff } from '../../components/DesktopHandoff.js';

const DESKTOP_UNDER_DEVELOPMENT = true;

function DesktopUnderDevelopment({ onDone }: { onDone: () => void }): React.ReactNode {
  const [dismissed, setDismissed] = useState(false);

  // Auto-dismiss after a short delay so the user is never stuck.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDismissed(true);
      onDone();
    }, 2000);
    return () => clearTimeout(timer);
  }, [onDone]);

  useInput(input => {
    if (dismissed) return;
    // Any key (including Escape/Enter) dismisses back to the prompt.
    setDismissed(true);
    onDone();
  });

  if (dismissed) return null;

  return (
    <Box flexDirection="column" paddingX={2}>
      <Text color="warning">gakrcli Desktop is currently under development.</Text>
      <Text>Not available in this build.</Text>
    </Box>
  );
}

export async function call(onDone: (result?: string, options?: {
  display?: CommandResultDisplay;
}) => void): Promise<React.ReactNode> {
  if (DESKTOP_UNDER_DEVELOPMENT) {
    return <DesktopUnderDevelopment onDone={() => onDone()} />;
  }
  return <DesktopHandoff onDone={onDone} />;
}

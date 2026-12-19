import React, { useState } from 'react';
import TextInput from '../../components/TextInput.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { Box, color, Text, useTheme } from '../../ink.js';
import { useKeybindings } from '../../keybindings/useKeybinding.js';
import type { SecretAction } from './types.js';
interface CheckExistingSecretStepProps {
  action: SecretAction;
  onActionChange: (action: SecretAction) => void;
  secretName: string;
  newApiKey: string;
  onNewApiKeyChange: (value: string) => void;
  onSecretNameChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}
const ACTIONS: SecretAction[] = ['use', 'update', 'rename'];
export function CheckExistingSecretStep({
  action,
  onActionChange,
  secretName,
  newApiKey,
  onNewApiKeyChange,
  onSecretNameChange,
  onSubmit,
  onCancel
}: CheckExistingSecretStepProps) {
  const [cursorOffset, setCursorOffset] = useState(0);
  const terminalSize = useTerminalSize();
  const [theme] = useTheme();
  const isTextInputVisible = action !== 'use';
  const cycleAction = (delta: number) => {
    const index = ACTIONS.indexOf(action);
    onActionChange(ACTIONS[(index + delta + ACTIONS.length) % ACTIONS.length]!);
  };
  const handlePrevious = () => cycleAction(-1);
  const handleNext = () => cycleAction(1);
  useKeybindings({
    'confirm:previous': handlePrevious,
    'confirm:next': handleNext,
    'confirm:yes': onSubmit
  }, {
    context: 'Confirmation',
    isActive: !isTextInputVisible
  });
  useKeybindings({
    'confirm:previous': handlePrevious,
    'confirm:next': handleNext
  }, {
    context: 'Confirmation',
    isActive: isTextInputVisible
  });
  useKeybindings({
    'confirm:no': onCancel
  }, {
    context: 'Confirmation',
    isActive: action === 'use'
  });
  const marker = (candidate: SecretAction) => action === candidate ? color('success', theme)('> ') : '  ';
  return <>{<Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold={true}>Install GitHub App</Text>
        <Text dimColor={true}>Setup API key secret</Text>
      </Box>
      <Box marginBottom={1}>
        <Text color="warning">{secretName} already exists in repository secrets!</Text>
      </Box>
      <Box marginBottom={1}>
        <Text>Would you like to:</Text>
      </Box>
      <Box marginBottom={1}>
        <Text>{marker('use')}Use the existing API key</Text>
      </Box>
      <Box marginBottom={1}>
        <Text>{marker('update')}Update the existing API key</Text>
      </Box>
      <Box marginBottom={1}>
        <Text>{marker('rename')}Create a new secret with a different name</Text>
      </Box>
      {action === 'update' && <>
          <Box marginBottom={1}>
            <Text>Enter the new API key for {secretName}:</Text>
          </Box>
          <TextInput value={newApiKey} onChange={onNewApiKeyChange} onSubmit={onSubmit} onPaste={onNewApiKeyChange} onExit={onCancel} focus={true} placeholder={'sk-\u2026 (paste your API key)'} mask="*" columns={terminalSize.columns} cursorOffset={cursorOffset} onChangeCursorOffset={setCursorOffset} showCursor={true} />
        </>}
      {action === 'rename' && <>
          <Box marginBottom={1}>
            <Text>Enter new secret name (alphanumeric with underscores):</Text>
          </Box>
          <TextInput value={secretName} onChange={onSecretNameChange} onSubmit={onSubmit} onExit={onCancel} focus={true} placeholder="e.g., OPENAI_API_KEY" columns={terminalSize.columns} cursorOffset={cursorOffset} onChangeCursorOffset={setCursorOffset} showCursor={true} />
        </>}
    </Box>}
    <Box marginLeft={3}>
      <Text dimColor={true}>↑/↓ to select · Enter to continue</Text>
    </Box>
  </>;
}

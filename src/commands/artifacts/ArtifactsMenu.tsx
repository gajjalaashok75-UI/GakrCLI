import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, Tabs, Tab, setClipboard, useInput } from '../../ink.js';
import type { ArtifactInfo } from './scanner.js';
import { openBrowser } from 'src/utils/browser.js';
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { useIsInsideModal } from '../../context/modalContext.js';
import { Select } from '../../components/CustomSelect/index.js';
import { Dialog } from '../../components/design-system/Dialog.js';
import { TextEntryDialog } from '../provider/provider.js';
import { updateSettingsForSource } from '../../utils/settings/settings.js';
import {
  getArtifactProviderSetting,
  getArtifactProviderSettingKeys,
  isArtifactProviderConfigured,
  resetArtifactSettingsCache,
  type ArtifactSettings,
} from '../../services/artifacts/config.js';
import { listProviders, getProvider } from '../../services/artifacts/registry.js';
import { startBrowserLogin } from '../../services/artifacts/browserLogin.js';
import type { ArtifactProviderName } from '../../services/artifacts/types.js';

type SettingsJson = Record<string, unknown> & ArtifactSettings;
type TabKind = 'published' | 'backends';
type ProviderAction = 'choose' | 'manual' | 'browser';

type ViewState =
  | { kind: 'main' }
  | { kind: 'provider'; provider: ArtifactProviderName };

const PROVIDER_LABEL: Record<ArtifactProviderName, string> = {
  netlify: 'Netlify',
  vercel: 'Vercel',
};

const PROVIDER_SUMMARY: Record<ArtifactProviderName, string> = {
  netlify: 'Static sites and HTML deploys (zip deploy API)',
  vercel: 'Vercel production deployments (v13 deployments API)',
};

type ManualField = {
  key: 'token' | 'project';
  label: string;
  placeholder: string;
  mask?: boolean;
};

function getManualFields(name: ArtifactProviderName): ManualField[] {
  if (name === 'netlify') {
    return [
      {
        key: 'token',
        label: 'API token',
        placeholder: 'Netlify personal access token',
        mask: true,
      },
      {
        key: 'project',
        label: 'Default site ID or name (optional)',
        placeholder: 'existing-site-name',
      },
    ];
  }
  return [
    {
      key: 'token',
      label: 'Access token',
      placeholder: 'Vercel access token',
      mask: true,
    },
    {
      key: 'project',
      label: 'Default project name (optional)',
      placeholder: 'artifact-deployment',
    },
  ];
}

function saveProviderSettings(
  name: ArtifactProviderName,
  values: { token?: string; project?: string },
): void {
  const patch: SettingsJson = {};
  const keys = getArtifactProviderSettingKeys(name);
  if (values.token !== undefined) {
    patch[keys.token] = values.token.trim() || undefined;
  }
  if (values.project !== undefined) {
    patch[keys.project] = values.project.trim() || undefined;
  }
  updateSettingsForSource('userSettings', patch);
  resetArtifactSettingsCache();
}

// ── Published view ─────────────────────────────────────────────────────────

function PublishedView({
  artifacts,
  onClose,
}: {
  artifacts: ArtifactInfo[];
  onClose: () => void;
}): React.ReactElement {
  const [selected, setSelected] = useState(0);

  useInput((input, key) => {
    if (input === 'q' || key.escape) {
      onClose();
      return;
    }
    if (artifacts.length === 0) return;
    if (key.upArrow) {
      setSelected(s => (s - 1 + artifacts.length) % artifacts.length);
      return;
    }
    if (key.downArrow) {
      setSelected(s => (s + 1) % artifacts.length);
      return;
    }
    if (key.return) {
      const target = artifacts[selected];
      if (target?.url) {
        void openBrowser(target.url);
      }
      return;
    }
    if (input === 'c') {
      const target = artifacts[selected];
      if (target?.url) {
        void setClipboard(target.url)
          .then(raw => {
            if (raw) process.stdout.write(raw);
          })
          .catch(() => undefined);
      }
    }
  });

  return (
    <Box flexDirection="column" paddingX={1} paddingY={0}>
      <Box marginBottom={1}>
        <Text bold>Session artifacts ({artifacts.length})</Text>
      </Box>

      {artifacts.length === 0 ? (
        <Text color="subtle">No artifacts uploaded this session. Run /use-artifacts to learn how.</Text>
      ) : (
        <Box flexDirection="column">
          {artifacts.map((a, idx) => (
            <ArtifactRow key={a.toolUseId} artifact={a} isSelected={idx === selected} />
          ))}
          <Box marginTop={1}>
            <Text color="subtle">{'↑/↓ select · Enter open · c copy URL · Esc exit'}</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}

function ArtifactRow({ artifact, isSelected }: { artifact: ArtifactInfo; isSelected: boolean }): React.ReactElement {
  const marker = isSelected ? '›' : ' ';
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={isSelected ? 'suggestion' : undefined}>{marker} </Text>
        <Text bold={isSelected} color={artifact.isError ? 'error' : undefined}>
          {artifact.basename}
        </Text>
        {artifact.hash ? <Text color="subtle"> ({artifact.hash})</Text> : null}
      </Box>
      {artifact.url ? (
        <Box marginLeft={2}>
          <Text color="background">{artifact.url}</Text>
        </Box>
      ) : (
        <Box marginLeft={2}>
          <Text color="error">{artifact.rawContent}</Text>
        </Box>
      )}
      {artifact.expiresAt ? (
        <Box marginLeft={2}>
          <Text color="subtle">expires: {artifact.expiresAt}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

// ── Backends view ──────────────────────────────────────────────────────────

function BackendsView({
  cursor,
  setCursor,
  onSelect,
  onClose,
  notice,
}: {
  cursor: number;
  setCursor: (updater: (c: number) => number) => void;
  onSelect: (provider: ArtifactProviderName) => void;
  onClose: () => void;
  notice: string | null;
}): React.ReactNode {
  const providers = listProviders();

  useInput((_input, key) => {
    if (key.upArrow) {
      setCursor(c => Math.max(0, c - 1));
    } else if (key.downArrow) {
      setCursor(c => Math.min(c + 1, Math.max(0, providers.length - 1)));
    } else if (key.escape) {
      onClose();
    } else if (key.return) {
      const provider = providers[cursor];
      if (provider) onSelect(provider.name);
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>Configure publish backends:</Text>
      {notice ? (
        <Box marginTop={1}>
          <Text color="success">{notice}</Text>
        </Box>
      ) : null}
      <Box flexDirection="column" marginTop={1}>
        {providers.map((provider, idx) => {
          const isCursor = idx === cursor;
          const configured = isArtifactProviderConfigured(provider.name);
          return (
            <Box key={provider.name} flexDirection="row">
              <Text>{isCursor ? '›' : ' '} </Text>
              <Text color={configured ? 'success' : undefined}>
                {configured ? '●' : '○'}
              </Text>
              <Text> </Text>
              <Text
                bold={isCursor}
                backgroundColor={isCursor ? 'suggestion' : undefined}
                color={isCursor ? 'inverseText' : undefined}
              >
                {PROVIDER_LABEL[provider.name]}
              </Text>
              <Text> </Text>
              <Text color={configured ? 'success' : undefined} dimColor={!configured}>
                {configured ? 'Configured' : 'Not configured'}
              </Text>
              <Text dimColor> — {PROVIDER_SUMMARY[provider.name]}</Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>↑↓ navigate · Enter configure · Tab switch tab · Esc close</Text>
        <Text dimColor>
          Tokens saved here are used by the artifact tool. Env fallback: GAKR_ARTIFACT_&lt;PROVIDER&gt;_TOKEN.
        </Text>
      </Box>
    </Box>
  );
}

// ── Provider configuration ─────────────────────────────────────────────────

function ManualConfigView({
  name,
  onBack,
  onSaved,
}: {
  name: ArtifactProviderName;
  onBack: () => void;
  onSaved: (msg: string) => void;
}): React.ReactNode {
  const label = PROVIDER_LABEL[name];
  const fields = getManualFields(name);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Record<'token' | 'project', string>>(() => ({
    token: getArtifactProviderSetting(name, 'token') ?? '',
    project: getArtifactProviderSetting(name, 'project') ?? '',
  }));

  if (step < fields.length) {
    const field = fields[step]!;
    const isToken = field.key === 'token';
    return (
      <TextEntryDialog
        resetStateKey={`${name}:${field.key}:${step}`}
        title={`${label} setup`}
        subtitle={`Step ${step + 1} of ${fields.length}`}
        description={`Enter the ${field.label} for ${label}. Leave blank to clear it.`}
        initialValue={draft[field.key]}
        placeholder={field.placeholder}
        mask={field.mask ? '*' : undefined}
        allowEmpty={!isToken}
        onSubmit={value => {
          setDraft(current => ({ ...current, [field.key]: value }));
          setStep(s => s + 1);
        }}
        onCancel={() => {
          if (step === 0) {
            onBack();
          } else {
            setStep(s => s - 1);
          }
        }}
      />
    );
  }

  return (
    <Dialog title={`${label} setup`} subtitle="Save configuration" onCancel={onBack}>
      <Box flexDirection="column" gap={1}>
        <Text>Review the values below, then save or go back to edit.</Text>
        <Box flexDirection="column">
          {fields.map(field => {
            const value = draft[field.key].trim();
            const display = !value
              ? '(empty)'
              : field.mask
                ? '•'.repeat(Math.min(value.length, 16))
                : value;
            return (
              <Text key={field.key} dimColor>
                {field.label}: {display}
              </Text>
            );
          })}
        </Box>
        <Select
          options={[
            { label: 'Save configuration', value: 'save' },
            { label: 'Back', value: 'back' },
          ]}
          defaultValue="save"
          defaultFocusValue="save"
          visibleOptionCount={2}
          onChange={(value: string) => {
            if (value === 'save') {
              saveProviderSettings(name, {
                token: draft.token,
                project: draft.project,
              });
              onSaved(`Configuration saved for ${label}.`);
            } else {
              setStep(fields.length - 1);
            }
          }}
          onCancel={onBack}
        />
      </Box>
    </Dialog>
  );
}

function BrowserLoginView({
  name,
  onBack,
  onComplete,
}: {
  name: ArtifactProviderName;
  onBack: () => void;
  onComplete: (msg: string) => void;
}): React.ReactNode {
  const label = PROVIDER_LABEL[name];
  const [prompt, setPrompt] = useState<{ url: string; userCode?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    let active = true;
    const handle = startBrowserLogin(name, {
      onPrompt: next => {
        if (active) setPrompt(next);
      },
    });
    handle.result
      .then(({ token }) => {
        if (!active) return;
        saveProviderSettings(name, { token });
        onCompleteRef.current(`Signed in to ${label} and saved token.`);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
      handle.cancel();
    };
  }, [name]);

  return (
    <Dialog
      title={`${label} browser sign in`}
      subtitle={error ? 'Sign in failed' : 'Waiting for authorization'}
      onCancel={onBack}
    >
      <Box flexDirection="column" gap={1}>
        {error ? (
          <Text color="error">{error}</Text>
        ) : prompt ? (
          <>
            <Text>Open this URL in your browser and approve the sign in:</Text>
            <Text color="background">{prompt.url}</Text>
            {prompt.userCode ? (
              <Text>Code: {prompt.userCode}</Text>
            ) : null}
            <Text dimColor>Waiting for approval... Press Esc to cancel.</Text>
          </>
        ) : (
          <Text>Opening your browser...</Text>
        )}
      </Box>
    </Dialog>
  );
}

function ProviderView({
  name,
  onBack,
  onComplete,
}: {
  name: ArtifactProviderName;
  onBack: () => void;
  onComplete: (msg: string) => void;
}): React.ReactNode {
  const label = PROVIDER_LABEL[name];
  const provider = getProvider(name);
  const [action, setAction] = useState<ProviderAction>('choose');

  if (action === 'manual') {
    return (
      <ManualConfigView
        name={name}
        onBack={() => setAction('choose')}
        onSaved={onComplete}
      />
    );
  }
  if (action === 'browser') {
    return (
      <BrowserLoginView
        name={name}
        onBack={() => setAction('choose')}
        onComplete={onComplete}
      />
    );
  }

  const configured = isArtifactProviderConfigured(name);
  const options: Array<{ label: string; value: string }> = [
    { label: 'Enter token manually', value: 'manual' },
    { label: 'Sign in with browser', value: 'browser' },
    ...(configured
      ? [{ label: 'Clear configuration', value: 'clear' }]
      : []),
  ];

  return (
    <Dialog
      title={`${label} setup`}
      subtitle={configured ? 'Configured' : 'Not configured'}
      onCancel={onBack}
      showNavigationHint
    >
      <Box flexDirection="column" gap={1}>
        <Text>{provider?.description ?? PROVIDER_SUMMARY[name]}</Text>
        <Select
          options={options}
          defaultValue="manual"
          defaultFocusValue="manual"
          visibleOptionCount={options.length}
          onChange={(value: string) => {
            if (value === 'manual') {
              setAction('manual');
            } else if (value === 'browser') {
              setAction('browser');
            } else if (value === 'clear') {
              saveProviderSettings(name, { token: '', project: '' });
              onComplete(`Cleared configuration for ${label}.`);
            }
          }}
          onCancel={onBack}
        />
      </Box>
    </Dialog>
  );
}

// ── Top-level panel ────────────────────────────────────────────────────────

export function ArtifactsMenu({
  artifacts,
  onExit,
}: {
  artifacts: ArtifactInfo[];
  onExit: (result?: string) => void;
}): React.ReactElement {
  const [tab, setTab] = useState<TabKind>('published');
  const [view, setView] = useState<ViewState>({ kind: 'main' });
  const [backendCursor, setBackendCursor] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const insideModal = useIsInsideModal();
  const { rows } = useTerminalSize();
  const contentHeight = insideModal ? rows + 1 : Math.max(14, Math.min(Math.floor(rows * 0.7), 24));

  useExitOnCtrlCDWithKeybindings();

  const handleClose = useCallback(() => {
    onExit('Artifacts panel dismissed');
  }, [onExit]);

  if (view.kind === 'provider') {
    return (
      <ProviderView
        name={view.provider}
        onBack={() => setView({ kind: 'main' })}
        onComplete={msg => {
          setNotice(msg);
          setView({ kind: 'main' });
        }}
      />
    );
  }

  return (
    <Tabs
      title="Artifacts"
      selectedTab={tab}
      onTabChange={id => setTab(id as TabKind)}
      contentHeight={contentHeight}
    >
      <Tab id="published" title="Published">
        <PublishedView artifacts={artifacts} onClose={handleClose} />
      </Tab>
      <Tab id="backends" title="Backends">
        <BackendsView
          cursor={backendCursor}
          setCursor={setBackendCursor}
          onSelect={provider => setView({ kind: 'provider', provider })}
          onClose={handleClose}
          notice={notice}
        />
      </Tab>
    </Tabs>
  );
}

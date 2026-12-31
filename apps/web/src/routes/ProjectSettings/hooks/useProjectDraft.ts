import type { MergePolicy, ProjectView, PushPolicy } from '@orc/contracts';
import * as React from 'react';
import type { ProjectSettingsService } from '../services/ProjectSettings';

/** The hourly limit that the daemon accepts. */
const MIN_TURNS = 1;
const MAX_TURNS = 1000;

export type ProjectField = 'name' | 'turns' | 'policy' | 'push';

/**
 * What was changed on the settings that save together, and not sent yet. `change` holds only what
 * differs from the project. A draft goes once the project has its value, or with `discard`.
 */
export function useProjectDraft(project: ProjectView) {
  const [name, setName] = React.useState<string | null>(null);
  const [turns, setTurns] = React.useState<string | null>(null);
  const [policy, setPolicy] = React.useState<MergePolicy | null>(null);
  const [pushPolicy, setPushPolicy] = React.useState<PushPolicy | null>(null);

  // Adjusted during render. Only when the project changed, so that a space typed after the saved name stays.
  const saved = JSON.stringify([project.name, project.maxTurnsPerHour, project.mergePolicy, project.pushPolicy]);
  const [seen, setSeen] = React.useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (name?.trim() === project.name) setName(null);
    if (turns !== null && Number(turns) === project.maxTurnsPerHour) setTurns(null);
    if (policy === project.mergePolicy) setPolicy(null);
    if (pushPolicy === project.pushPolicy) setPushPolicy(null);
  }

  const count = Number(turns ?? project.maxTurnsPerHour);
  const isNameValid = (name ?? project.name).trim() !== '';
  const isCountValid = Number.isInteger(count) && count >= MIN_TURNS && count <= MAX_TURNS;
  const change: ProjectSettingsService.Change = {};
  const changed: ProjectField[] = [];
  if (name !== null && name.trim() !== project.name) {
    change.name = name.trim();
    changed.push('name');
  }
  if (turns !== null && (turns === '' || count !== project.maxTurnsPerHour)) {
    change.maxTurnsPerHour = count;
    changed.push('turns');
  }
  if (policy !== null && policy !== project.mergePolicy) {
    change.mergePolicy = policy;
    changed.push('policy');
  }
  if (pushPolicy !== null && pushPolicy !== project.pushPolicy) {
    change.pushPolicy = pushPolicy;
    changed.push('push');
  }

  return {
    name: name ?? project.name,
    turns: turns ?? String(project.maxTurnsPerHour),
    policy: policy ?? project.mergePolicy,
    pushPolicy: pushPolicy ?? project.pushPolicy,
    // Back at the saved value is no draft, so the field follows the project again.
    setName: (value: string) => setName(value === project.name ? null : value),
    setTurns: (value: string) => setTurns(value === String(project.maxTurnsPerHour) ? null : value),
    setPolicy,
    setPushPolicy,
    isNameValid,
    isCountValid,
    isValid: isNameValid && isCountValid,
    change,
    changed,
    discard: () => {
      setName(null);
      setTurns(null);
      setPolicy(null);
      setPushPolicy(null);
    },
  };
}

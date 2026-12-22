import { FileMemoryStore } from '@future-agi/omega-memory';

export const DEFAULT_LESSONS_PATH = '.zamu/memory.json';
export const RECALL_LIMIT = 3;

export interface LessonInput {
  rule: string;
  outcome: string;
  note: string;
  repo: string;
}

export interface Lessons {
  remember(input: LessonInput): Promise<void>;
  // Up to RECALL_LIMIT notes for this rule in this repo, newest first.
  recall(rule: string, repo: string): Promise<string[]>;
}

// Lessons are workspace-scoped memory records, one per outcome. The repo is the workspace id,
// so one repo never reads another's notes.
export function createLessons(path: string = DEFAULT_LESSONS_PATH): Lessons {
  const store = new FileMemoryStore(path);

  return {
    async remember({ rule, outcome, note, repo }) {
      await store.put({
        kind: 'episodic',
        scope: 'workspace',
        workspaceId: repo,
        tags: [rule],
        importance: 0.5,
        content: `${outcome}: ${note}`,
      });
    },
    async recall(rule, repo) {
      const records = await store.list('workspace');
      return records
        .filter((record) => record.workspaceId === repo && record.tags.includes(rule))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, RECALL_LIMIT)
        .map((record) => record.content);
    },
  };
}

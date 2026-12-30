import type { ToolAccessReply } from '../../../../shared/settings/tool-access';
import { getToolAccess, saveToolAccess } from '../api/drafting-api';
import { Store } from '../lib/store';
import { DRAFTING_TOOLS } from '../lib/tool-catalog';

type Changes = Readonly<Record<string, boolean>>;
export interface ToolAccessPorts {
  read(): Promise<ToolAccessReply>;
  save(changes: Changes): Promise<ToolAccessReply>;
}
export interface ToolAccessState {
  status: 'loading' | 'ready' | 'failed';
  /** What applies now, including changes that are still being saved. */
  disabled: ReadonlySet<string>;
  saving: boolean;
  /** Why the last read or save failed. */
  problem: string | null;
}

/** The tools that are off with these choices. A tool nobody chose for has its default. */
const switchedOff = (chosen: Changes): ReadonlySet<string> =>
  new Set(DRAFTING_TOOLS.filter(tool => !tool.alwaysOn && !(chosen[tool.name] ?? tool.onByDefault)).map(tool => tool.name));

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Which tools the administrator allows. A change shows at once, and is taken back when the server does not save it. */
export class ToolAccess {
  readonly store = new Store<ToolAccessState>({ status: 'loading', disabled: switchedOff({}), saving: false, problem: null });
  private saved: Changes = {};
  private pending: Changes[] = [];
  private queue: Promise<void> = Promise.resolve();
  /** Grows with every read and change, so that a reply that was overtaken is not used. */
  private turn = 0;

  constructor(private readonly ports: ToolAccessPorts = { read: getToolAccess, save: saveToolAccess }) {}

  /** Read the settings again. While they have never been read, every tool has its default. */
  load = async () => {
    if (this.pending.length) return;
    const turn = ++this.turn;
    try {
      const { tools } = await this.ports.read();
      if (turn !== this.turn) return;
      this.saved = tools;
      this.show({ status: 'ready', problem: null });
    } catch (error) {
      if (turn === this.turn) this.show({ status: this.store.get().status === 'ready' ? 'ready' : 'failed', problem: message(error) });
    }
  };

  /** Switch tools on (true) or off (false). Saves run one after the other, so the last click wins. */
  change = (changes: Changes): Promise<void> => {
    if (!Object.keys(changes).length) return this.queue;
    this.turn++;
    this.pending = [...this.pending, changes];
    this.show({ problem: null });
    this.queue = this.queue.then(async () => {
      let problem = this.store.get().problem;
      try {
        this.saved = (await this.ports.save(changes)).tools;
      } catch (error) {
        problem = message(error);
      }
      this.pending = this.pending.filter(item => item !== changes);
      this.show({ problem });
    });
    return this.queue;
  };

  private show(state: Partial<ToolAccessState>) {
    this.store.set({ ...state, disabled: switchedOff(Object.assign({}, this.saved, ...this.pending)), saving: this.pending.length > 0 });
  }
}

import {
  createDataDeletion,
  type DataDeletion,
  type DataDeletionStep,
} from "../../data-deletion/data-deletion";
import { repositoryLabel } from "../../login/login";
import {
  dataDeletedNotice,
  dataDeletionForm,
  dataDeletionOutcome,
} from "../../ui/data-deletion/data-deletion-view";
import type { CoreCommands, DataDeletionOutcome } from "../api";
import type { AppSession, NativeRunningApp } from "../app-session";
import type { EngineEvents } from "../engine-events";
import type { HostServices } from "../host-services";
import { hostArgon2id } from "../runtime/host-argon2";
import type { SessionEnding } from "../session-ending";
import {
  invalidParams,
  notReady,
  stringParam,
  type CommandHandler,
} from "./command-context";

type Result<Name extends keyof CoreCommands> = CoreCommands[Name]["result"];

interface HeldDeletion {
  readonly owner: NativeRunningApp;
  readonly deletion: DataDeletion;
}

export function createDataDeletionCommands(context: {
  readonly host: HostServices;
  readonly app: AppSession;
  readonly events: EngineEvents;
  readonly ending: SessionEnding;
}): Record<string, CommandHandler> {
  const { host, app, events, ending } = context;
  let held: HeldDeletion | null = null;
  let busy = false;

  app.onAppStarted(({ engine }) => () => {
    if (held?.owner.engine === engine) held = null;
  });

  function running(): NativeRunningApp {
    const current = app.current();
    if (current === null) throw notReady();
    events.attach(current);
    return current;
  }

  function deletionFor(current: NativeRunningApp): DataDeletion {
    return createDataDeletion({
      engine: current.engine,
      adapter: current.adapter,
      provider: app.activeProviderWording(),
      repository: repositoryLabel(current.session.coordinates),
      argon2id: hostArgon2id(host.crypto),
    });
  }

  async function exclusively<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw invalidParams();
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  /** Holds the deletion only while it offers to continue. */
  async function settle(
    pending: HeldDeletion,
    step: DataDeletionStep,
  ): Promise<DataDeletionOutcome> {
    held = null;
    const outcome = dataDeletionOutcome(step, app.activeProviderWording());
    if (step.kind === "deleted") {
      await ending.end(
        pending.owner,
        "dataDeleted",
        dataDeletedNotice(step.sharesLeft),
      );
    } else if (outcome.kind === "retry" || outcome.kind === "confirmAnyway") {
      held = pending;
    }
    return outcome;
  }

  return {
    async "dataDeletion.form"(): Promise<Result<"dataDeletion.form">> {
      return { form: dataDeletionForm(deletionFor(running()).describe()) };
    },

    async "dataDeletion.start"(params): Promise<Result<"dataDeletion.start">> {
      const passphrase = stringParam(params, "passphrase");
      return exclusively(async () => {
        const current = running();
        const deletion = deletionFor(current);
        if (deletion.describe().kind !== "byApp") throw invalidParams();
        const previous = held;
        held = null;
        previous?.deletion.cancel();
        const step = await deletion.start(passphrase);
        return { outcome: await settle({ owner: current, deletion }, step) };
      });
    },

    async "dataDeletion.continue"(): Promise<
      Result<"dataDeletion.continue">
    > {
      return exclusively(async () => {
        const current = running();
        const pending = held;
        if (pending?.owner !== current) throw notReady();
        const step = await pending.deletion.continue();
        return { outcome: await settle(pending, step) };
      });
    },

    async "dataDeletion.cancel"(): Promise<Result<"dataDeletion.cancel">> {
      if (busy) throw invalidParams();
      const pending = held;
      held = null;
      pending?.deletion.cancel();
      return {};
    },
  };
}

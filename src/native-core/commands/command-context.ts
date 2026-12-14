import { isProviderId, type ProviderId } from "../../forge/repo-coordinates";
import type { CoreError, CoreEvents } from "../api";
import { coreLevelError } from "../core-errors";

export type CommandParams = Readonly<Record<string, unknown>>;

export type CommandHandler = (params: CommandParams) => Promise<unknown>;

export type EmitCoreEvent = <Name extends keyof CoreEvents>(
  event: Name,
  payload: CoreEvents[Name],
) => void;

export class CoreCommandError extends Error {
  constructor(readonly coreError: CoreError) {
    super(coreError.kind);
    this.name = "CoreCommandError";
  }
}

export function invalidParams(): CoreCommandError {
  return new CoreCommandError(coreLevelError("invalidParams"));
}

export function notReady(): CoreCommandError {
  return new CoreCommandError(coreLevelError("notReady"));
}

export function stringParam(params: CommandParams, name: string): string {
  const value = params[name];
  if (typeof value !== "string") throw invalidParams();
  return value;
}

export function pathParam(params: CommandParams, name: string): string[] {
  const value = params[name];
  if (!Array.isArray(value) || !value.every((s) => typeof s === "string")) {
    throw invalidParams();
  }
  return value as string[];
}

export function booleanParam(params: CommandParams, name: string): boolean {
  const value = params[name];
  if (typeof value !== "boolean") throw invalidParams();
  return value;
}

export function optionalBooleanParam(
  params: CommandParams,
  name: string,
): boolean | undefined {
  const value = params[name];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw invalidParams();
  return value;
}

export function nullablePositiveIntegerParam(
  params: CommandParams,
  name: string,
): number | null {
  const value = params[name];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw invalidParams();
  }
  return value;
}

export function providerParam(params: CommandParams, name: string): ProviderId {
  const value = params[name];
  if (!isProviderId(value)) throw invalidParams();
  return value;
}

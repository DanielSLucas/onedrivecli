import { CliError } from '../errors.ts';
import type { CommandInput } from './command.ts';

// Shared parsing of command options and arguments.

export function argument({ positionals }: CommandInput, index: number, what: string): string {
  const value = positionals[index];
  if (!value) throw new CliError('usage', `Missing ${what}: pass it after the command.`);
  return value;
}

/** Like `argument`, for one that may be left out. An empty value is a usage error: it is usually an unset variable. */
export function optionalArgument(input: CommandInput, index: number, what: string): string | undefined {
  return input.positionals[index] === undefined ? undefined : argument(input, index, what);
}

/** The option's text, or undefined when it was not given. An empty value is a usage error. */
export function text({ values }: CommandInput, name: string): string | undefined {
  const value = values[name];
  if (typeof value !== 'string') return undefined;
  if (!value.trim()) throw new CliError('usage', `--${name} must not be empty.`);
  return value;
}

export function positiveInteger<T>(input: CommandInput, name: string, fallback: T): number | T {
  const value = text(input, name);
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new CliError('usage', `--${name} must be a positive integer.`);
  return number;
}

export function choice<const T extends string>(input: CommandInput, name: string, allowed: readonly T[], fallback: T): T {
  const value = text(input, name) ?? fallback;
  if (!allowed.includes(value as T)) throw new CliError('usage', `--${name} must be one of: ${allowed.join(', ')}.`);
  return value as T;
}

/** An ISO 8601 date or timestamp still to come, normalized to UTC. */
export function futureTimestamp(input: CommandInput, name: string, now: Date): string | undefined {
  const value = text(input, name);
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(date.valueOf())) throw new CliError('usage', `--${name} must be a valid ISO 8601 timestamp.`);
  if (date <= now) throw new CliError('usage', `--${name} must be in the future.`);
  return date.toISOString();
}

/** Help text for the item argument most commands take. */
export const TARGET_HELP = 'path (/Documents/a.txt), id:ITEM or sharing link';

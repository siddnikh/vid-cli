export type CommandArgs = { positional: string[]; flags: Record<string, string | true> };

export type Command = {
  usage: string;
  summary: string;
  run(args: CommandArgs): Promise<Record<string, unknown>>;
};

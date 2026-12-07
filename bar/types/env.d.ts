/** Set by busy-cli build. Defaults to the firmware's localhost. */
declare const __BUSY_ADDR__: string;

declare function listen(
  type: "input",
  handler: (event: {
    readonly key: "ok" | "start" | "back" | "encoder";
    readonly action: "press" | "release" | "short" | "long" | "repeat" | "clockwise" | "counterclockwise";
  }) => void,
): () => void;

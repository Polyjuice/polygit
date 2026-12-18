import { nanoid } from "nanoid";
import { lasting, shout } from "plain-words";

export const report = () => `${shout("read")} ${lasting(60000)} ${nanoid().length}`;

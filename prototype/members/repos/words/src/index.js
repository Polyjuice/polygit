import ms from "ms";

/** A length of time in words, such as "2m". */
export const lasting = (milliseconds) => ms(milliseconds);

export const shout = (text) => text.toUpperCase();

import { z } from 'zod';
import { textSchema } from './common.ts';

export const MAX_OPTIONS = 6;
export const optionLabelSchema = textSchema(200);

/** One answer that the asker suggests. */
export const questionOptionSchema = z.object({
  label: z.string(),
  /** What choosing it means, in a line. */
  explanation: z.string().optional(),
  /** At most one of a question where only one can be chosen. */
  recommended: z.boolean().optional(),
});
export type QuestionOption = z.infer<typeof questionOptionSchema>;

/** The page shows an option with it and the asker reads it, so that the owner can also write "B". */
export const optionLetter = (index: number): string => String.fromCharCode(65 + index);
export const letteredOptions = (options: readonly QuestionOption[]): string[] => options.map(({ label }, index) => `${optionLetter(index)}. ${label}`);

/** What the owner answers: options by their label, words of their own, or both. */
export const questionAnswerSchema = z
  .strictObject({ answer: textSchema(20_000).optional(), chosen: z.array(optionLabelSchema).max(MAX_OPTIONS).optional() })
  .refine(({ answer, chosen = [] }) => answer !== undefined || chosen.length > 0, 'Choose an option or write an answer');
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

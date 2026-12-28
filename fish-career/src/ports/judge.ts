import type { JevAnswers } from '../domain/answers.js';
import type { Question } from '../domain/rubric.js';

// The judge port. `ask` receives the assembled state string (profile plus
// posting) and the questions to answer about it, and returns one typed answer
// under each question's ID with the cost data every trace needs.
export interface JudgeAnswer {
  answers: JevAnswers;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  model: string;
  attempts: number;
}

export interface Judge {
  ask(state: string, questions: Record<string, Question>): Promise<JudgeAnswer>;
}

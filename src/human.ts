import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { HumanPrompter, Question } from "./types.js";

export class StdioHumanPrompter implements HumanPrompter {
  available(): boolean {
    return Boolean(stdin.isTTY && stdout.isTTY);
  }

  async ask(questions: Question[]): Promise<Record<string, string>> {
    const rl = createInterface({ input: stdin, output: stdout });
    const answers: Record<string, string> = {};
    try {
      for (const question of questions) {
        stdout.write(`\n[${question.id}] ${question.from} → you:\n${question.text}\n`);
        const answer = (await rl.question("Answer (empty to skip): ")).trim();
        if (answer) answers[question.id] = answer;
      }
    } finally {
      rl.close();
    }
    return answers;
  }
}

export class SilentHumanPrompter implements HumanPrompter {
  available(): boolean {
    return false;
  }

  async ask(): Promise<Record<string, string>> {
    return {};
  }
}

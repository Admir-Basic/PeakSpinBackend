import { createServer } from './app';
import { defaultConfig, productionProblems } from './config';

const problems = productionProblems(defaultConfig());
if (problems.length) {
  console.error(['PeakSpin server ne kreće u produkciji:', ...problems.map((p) => ` - ${p}`)].join('\n'));
  process.exit(1);
}

const server = await createServer();
const { gamePort, httpPort } = await server.listen();
console.log(`PeakSpin server: sobe ws://0.0.0.0:${gamePort}, REST http://0.0.0.0:${httpPort}`);

const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

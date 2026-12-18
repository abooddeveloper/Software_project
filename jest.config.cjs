/** @type {import('jest').Config} */
module.exports = {
  testRegex: 'src/.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.spec.json' }],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  clearMocks: true,
  collectCoverageFrom: [
    'src/modules/**/{application,domain}/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/index.ts',
  ],
  coverageReporters: ['text-summary', 'text', 'lcov'],
  // NFR-06: CI fails when line coverage of domain/application logic drops below 70%.
  coverageThreshold: { global: { lines: 70 } },
};

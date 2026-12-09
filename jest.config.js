/** @type {import('ts-jest').JestConfigWithTsJest} **/
module.exports = {
  preset: "ts-jest",
  testEnvironment: "jsdom",
  setupFilesAfterEnv: ["<rootDir>/jest-setup.ts"],
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "\\.(css|less|scss|sass)$": "identity-obj-proxy",
  },
  transform: {
    "^.+\\.(ts|tsx)$": [
      "ts-jest",
      {
        tsconfig: {
          rootDir: ".",
          module: "CommonJS",
          moduleResolution: "node",
          jsx: "react-jsx",
          noEmit: false,
          types: ["jest", "node", "@testing-library/jest-dom"],
        },
      },
    ],
  },
};

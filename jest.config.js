// Minimum configuration necessary: the jest-expo preset already handles
// Expo/React Native's transform and transformIgnorePatterns setup. The one
// thing it does not do automatically is resolve this project's TypeScript
// path alias (tsconfig.json's "@/*" -> "./src/*"), which Metro resolves
// natively at runtime/build time but Jest's own module resolution does not
// — so that one mapping is added explicitly below, and nothing else.
module.exports = {
  preset: 'jest-expo',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
};

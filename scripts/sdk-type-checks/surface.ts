// AP-TC-118 S001, AP-TC-119 (#1890): the types of the agent contract that the
// SDK reference in docs/plugin-sdk.md promises to an agent author are exports
// of the SDK barrel.
//
// A type export is erased when the SDK is built, so a test cannot observe it at
// run time. The compiler can: `npm run lint:sdk-types` compiles this file, and
// a name that the barrel does not export is an error here. Until #1890 a test
// searched the text of the barrel for each name.
export type {
  AgentCapabilities,
  AgentContract,
  AgentContractMethodName,
  AgentLaunchContext,
  AgentLaunchDescriptor,
  AgentPermissionsModel,
  AgentPluginHandle,
  DeclarativeAgentContract,
  DefineAgentPluginOptions,
  VersionProbeSpec,
  WorkspaceWriteSpec,
} from "../../plugin-sdk/src/index.js";

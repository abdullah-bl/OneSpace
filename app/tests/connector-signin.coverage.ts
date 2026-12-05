// plans/21 §5 (each person's own account, the directory, off in a chat): public functions, each
// checked in connector-signin.test.ts.
export const CONNECTOR_SIGNIN_COVERED = [
  "dataSources:directory",
  "dataSources:forThread",
  "dataSources:setInThread",
  "connectorAuth:callbackInfo",
  "connectorAuth:discover",
  "connectorAuth:agents",
  "connectorAuth:disconnectAll",
  "connectorAuth:mine",
  "connectorAuth:needed",
  "connectorAuth:start",
  "connectorAuth:finish",
  "connectorAuth:disconnect",
];

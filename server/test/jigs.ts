import * as jigManager from "../services/jig-manager.js";

type JigErrorArgs = ConstructorParameters<typeof jigManager.JigError>;

/** The error that the jig manager of the test throws, which can be a mock. */
export function makeJigError(code: JigErrorArgs[1], message = "error", data?: JigErrorArgs[2]) {
  return new jigManager.JigError(message, code, data);
}

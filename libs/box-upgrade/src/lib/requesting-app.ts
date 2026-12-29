/** The app that asks a root unit for something, as its refusals name it. */
export interface RequestingApp {
  /** As it starts a sentence, such as `The server`. */
  name: string;
  packageName: string;
}

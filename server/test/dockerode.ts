// The two parts of `dockerode` that pull an image: a pull gives a stream, and
// `followProgress` calls back when the stream ends.
export type DockerPull = (
  image: string,
  cb: (err: Error | null, stream: { pipe: () => void } | null) => void,
) => void;
export type DockerFollowProgress = (stream: unknown, cb: (err: Error | null) => void) => void;

export const pullsAtOnce: DockerPull = (_image, cb) => cb(null, { pipe: () => {} });
export const progressEnds: DockerFollowProgress = (_stream, cb) => cb(null);

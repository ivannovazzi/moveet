declare namespace NodeJS {
  interface ProcessEnv {
    PORT?: string;
    HOST?: string;
    API_TOKEN?: string;
    SIMULATOR_API_TOKEN?: string;
    CORS_ORIGINS?: string;
    SOURCE_TYPE?: string;
    SOURCE_CONFIG?: string;
    SINK_TYPES?: string;
    [key: `SINK_${string}_CONFIG`]: string | undefined;
  }
}

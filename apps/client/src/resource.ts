import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "./api";

export function useResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    generation.current += 1;
    const request = generation.current;
    setLoading(true);
    setError("");
    try {
      const result = await load();
      if (request === generation.current) {
        setData(result);
      }
    } catch (failure) {
      if (request === generation.current) {
        setError(describeError(failure));
      }
    } finally {
      if (request === generation.current) {
        setLoading(false);
      }
    }
  }, [load]);

  useEffect(() => {
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  return { data, error, loading, reload, setData };
}

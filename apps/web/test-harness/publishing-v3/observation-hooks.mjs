/** TEST ONLY: exact-source instrumentation, no provider fact or handle minting. */
export function instagramObservationHooks(authorityPath) {
  return {
    name: "explicit-native-instagram-observation-boundaries",
    enforce: "pre",
    transform(code, id) {
      if (id.split("?")[0] !== authorityPath) return;
      const getter = '  if (proof.result.kind === "public_fact")';
      if (code.split(getter).length !== 2)
        throw new Error("closed_observation_getter_seam_changed");
      const check = `  const __frozen = (value) => value === null || typeof value !== 'object' || (Object.isFrozen(value) && Object.values(value).every(__frozen));
  const __ownedFrozen = __frozen(proof.result);
  const __flags = Reflect.get(globalThis,Symbol.for('slowlane.instagram.observation.frozen')) ?? [];
  __flags.push({kind:proof.result.kind,ownedFrozen:__ownedFrozen});
  Reflect.set(globalThis,Symbol.for('slowlane.instagram.observation.frozen'),__flags);
  if(!__ownedFrozen)throw new Error('genuine_observation_owned_value_not_deeply_frozen');
`;
      code = code.replace(getter, check + getter);
      const dispatch =
        "result: ownInstagramObservedResult(result),\n    httpInvoked,\n    mutationInvoked,\n  });\n  return observation;";
      if (code.split(dispatch).length !== 2)
        throw new Error("closed_actual_private_dispatch_return_changed");
      // N3 installs this hook only after its genuine fixture is established. The
      // handle/result already came from the actual closed executor/WeakMap. The
      // hook changes scheduling only; lease/fence/time/provider facts stay real.
      return code.replace(
        dispatch,
        dispatch.replace(
          "  return observation;",
          "  const schedulingPause=Reflect.get(globalThis,Symbol.for('slowlane.instagram.test.observation.pause'));if(typeof schedulingPause==='function')await schedulingPause(phase.kind);\n  return observation;",
        ),
      );
    },
  };
}

const {createRunOncePlugin, withPodfile, withXcodeProject} = require('@expo/config-plugins');

const PHASE_NAME = '[ONE Filer] Archive prebuilt framework dSYMs';
const SHELL_SCRIPT = `set -e
if [ "\${ACTION:-}" != "install" ] || [ "\${PLATFORM_NAME:-}" != "iphoneos" ] || [ "\${CONFIGURATION:-}" != "Release" ]; then
  exit 0
fi
. "$REACT_NATIVE_PATH/scripts/xcode/with-environment.sh"
"$NODE_BINARY" "$SRCROOT/../scripts/archive-prebuilt-dsyms.cjs"
`;
const BEGIN = '# @generated begin one-filer-prebuilt-dsyms';
const END = '# @generated end one-filer-prebuilt-dsyms';

/** Install one app-only phase; CocoaPods moves it after framework embedding below. */
function installArchivePhase(project) {
  const target = project.getTarget('com.apple.product-type.application');
  if (!target) throw new Error('Prebuilt dSYMs require an iOS application target.');
  const phases = project.hash.project.objects.PBXShellScriptBuildPhase || {};
  let phaseRef = target.target.buildPhases.find(function(ref) {
    return phases[ref.value]?.name?.replace(/^"|"$/g, '') === PHASE_NAME;
  });
  if (!phaseRef) {
    const added = project.addBuildPhase([], 'PBXShellScriptBuildPhase', PHASE_NAME, target.uuid, {
      shellPath: '/bin/bash', shellScript: '',
    });
    phaseRef = {value: added.uuid, comment: PHASE_NAME};
  }
  const phase = project.hash.project.objects.PBXShellScriptBuildPhase[phaseRef.value];
  phase.shellScript = JSON.stringify(SHELL_SCRIPT);
  phase.alwaysOutOfDate = 1;
  phase.runOnlyForDeploymentPostprocessing = 1;
  target.target.buildPhases = target.target.buildPhases.filter(function(ref) {
    return ref.value !== phaseRef.value;
  });
  target.target.buildPhases.push(phaseRef);

}

/** Keep the phase last even on a clean prebuild, when CocoaPods adds embed phases later. */
function installPostIntegrate(contents) {
  const start = contents.indexOf(BEGIN);
  if (start !== -1) {
    const end = contents.indexOf(END, start);
    if (end === -1) throw new Error('Unterminated prebuilt dSYM Podfile integration.');
    contents = contents.slice(0, start) + contents.slice(end + END.length).replace(/^\n/, '');
  }
  const hook = /post_integrate\s+do\s+\|(\w+)\|[^\n]*\n/.exec(contents);
  const installer = hook?.[1] || 'installer';
  const body = `${BEGIN}
  # The archive step must inspect the binaries embedded by [CP] Embed Pods Frameworks.
  ${installer}.aggregate_targets.map(&:user_project).uniq.each do |project|
    project.native_targets.each do |target|
      next unless target.product_type == 'com.apple.product-type.application'
      phase = target.shell_script_build_phases.find { |item| item.name == '${PHASE_NAME}' }
      next unless phase
      target.build_phases.delete(phase)
      target.build_phases << phase
    end
    project.save
  end
${END}
`;
  if (hook) {
    const offset = hook.index + hook[0].length;
    return contents.slice(0, offset) + body + contents.slice(offset);
  }
  return `${contents.trimEnd()}\n\npost_integrate do |installer|\n${body}end\n`;
}

/** Supply real, UUID-checked symbols for the device release frameworks at archive time. */
function withIosPrebuiltDsyms(config) {
  config = withXcodeProject(config, function(mod) {
    installArchivePhase(mod.modResults);
    return mod;
  });
  return withPodfile(config, function(mod) {
    mod.modResults.contents = installPostIntegrate(mod.modResults.contents);
    return mod;
  });
}

module.exports = createRunOncePlugin(withIosPrebuiltDsyms, 'withIosPrebuiltDsyms', '1.0.0');
module.exports.installArchivePhase = installArchivePhase;
module.exports.installPostIntegrate = installPostIntegrate;
module.exports.PHASE_NAME = PHASE_NAME;

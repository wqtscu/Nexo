#!/usr/bin/env python3
"""Create a local Mac App Store candidate. This command never uploads or installs."""
import argparse
from collections import Counter
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BUILD = ROOT / 'build/store'
QA_ID = 'studio.nexo.store.localqa'
MICROPHONE = 'com.apple.security.device.microphone'
PRIVACY_POLICY = 'NexoPrivacyPolicyURL'
SUPPORT_URL = 'NexoSupportURL'

def run(*args, **kwargs):
    return subprocess.run([str(arg) for arg in args], check=True, **kwargs)

def runtime_mach_objects(app):
    for file in sorted(app.rglob('*')):
        if not file.is_file() or file.is_symlink() or file == app/'Contents/MacOS/Nexo':
            continue
        with file.open('rb') as source:
            head = source.read(16)
        if head[:4] in (b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe'):
            yield file, struct.unpack_from('<I',head,12)[0] == 2
        elif head[:4] in (b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'):
            file_type = run('/usr/bin/file','-b',file,capture_output=True,text=True).stdout
            if 'Mach-O' in file_type:
                yield file, 'executable' in file_type

def place_runtime_code(app, audited, minimum):
    contents = app / 'Contents'
    core = contents / 'Resources/voltfigure-core'
    sources = {str(file.relative_to(core)): executable for file, executable in runtime_mach_objects(app)}
    linkage = {item['file']: item for item in audited}
    if sources.keys() != linkage.keys():
        raise ValueError('Bundled Mach-O inventory differs from the audited runtime.')

    names = Counter((executable, Path(source).name.casefold()) for source, executable in sources.items())
    destinations = {}
    for source, executable in sources.items():
        name = Path(source).name
        if names[executable, name.casefold()] > 1:
            name = hashlib.sha256(source.encode()).hexdigest()[:12] + '-' + name
        folder = 'Helpers' if executable else 'Frameworks'
        destinations[source] = contents / folder / name
    if len({str(path).casefold() for path in destinations.values()}) != len(sources):
        raise ValueError('Runtime files collide in the bundle code directories.')

    python = 'runtime/darwin-arm64/python'
    interpreter = f'{python}/bin/python3.12'
    python_library = destinations[f'{python}/lib/libpython3.12.dylib']
    for source, destination in destinations.items():
        current = core / source
        destination.parent.mkdir(exist_ok=True)
        if source == interpreter:
            # Moving the CPython binary changes how it locates the stdlib.
            # The launcher supplies the bundled home even for isolated workers.
            current.unlink()
        else:
            current.rename(destination)
        current.symlink_to(os.path.relpath(destination, current.parent))

    for source, destination in destinations.items():
        if source == interpreter:
            continue
        entry = linkage[source]
        edits = []
        if entry['installNames'] and Path(source).name != destination.name:
            edits.extend(['-id', '@rpath/' + destination.name])
        for dependency in entry['relativeDependencies']:
            target = destinations[dependency['file']]
            load = '@loader_path/' + os.path.relpath(target, destination.parent)
            if load != dependency['load']:
                edits.extend(['-change', dependency['load'], load])
        if edits:
            run('/usr/bin/install_name_tool', *edits, destination)

    helper = destinations[interpreter]
    rpath = '@loader_path/' + os.path.relpath(python_library.parent, helper.parent)
    run('/usr/bin/xcrun', 'clang', '-arch', 'arm64', f'-mmacosx-version-min={minimum}',
        '-O2', '-Wall', '-Wextra', '-Werror', HERE/'python_launcher.c', python_library,
        f'-Wl,-rpath,{rpath}', '-o', helper)
    for source, destination in destinations.items():
        if (core / source).resolve(strict=True) != destination:
            raise ValueError(f'Bundled runtime alias does not resolve to its code: {source}')
    return {str((core/source).relative_to(contents)): str(destination.relative_to(contents))
            for source, destination in destinations.items()}

def verify_runtime_code_seal(contents, locations):
    sealed = plistlib.loads((contents/'_CodeSignature/CodeResources').read_bytes())['files2']
    for alias, code in locations.items():
        entry = sealed.get(code, {})
        if not ('cdhash' in entry or 'requirement' in entry):
            raise ValueError(f'Runtime file was not sealed as nested code: {code}')
        if 'symlink' not in sealed.get(alias, {}):
            raise ValueError(f'Runtime resource alias was not sealed: {alias}')

def arm64_deployment_target(file):
    with file.open('rb') as stream:
        magic=stream.read(4)
        if magic in (b'\xca\xfe\xba\xbe',b'\xca\xfe\xba\xbf'):
            count=struct.unpack('>I',stream.read(4))[0]
            entry=struct.Struct('>IIIII' if magic[-1]==0xbe else '>IIQQII')
            for _ in range(min(count,64)):
                arch, _, offset, *_=entry.unpack(stream.read(entry.size))
                if arch==0x0100000c:
                    stream.seek(offset)
                    magic=stream.read(4)
                    break
        if magic!=b'\xcf\xfa\xed\xfe':
            return None
        arch, _, _, commands, *_=struct.unpack('<7I',stream.read(28))
        if arch!=0x0100000c:
            return None
        targets=[]
        for _ in range(commands):
            command,size=struct.unpack('<II',stream.read(8))
            if size<8:
                return None
            payload=stream.read(size-8)
            if command==0x32 and struct.unpack_from('<I',payload)[0]==1:  # LC_BUILD_VERSION, macOS
                targets.append(struct.unpack_from('<I',payload,4)[0])
            elif command==0x24:  # LC_VERSION_MIN_MACOSX
                targets.append(struct.unpack_from('<I',payload)[0])
        if not targets:
            return None
        version=max(targets)
        return version>>16,(version>>8)&255,version&255

def deployment_issues(app, files, minimum):
    advertised=tuple(map(int,minimum.split('.')))
    advertised=(advertised+(0,0))[:3]
    issues={}
    for file in files:
        target=arm64_deployment_target(file)
        if target is None or target>advertised:
            issues[str(file.relative_to(app))]='.'.join(map(str,target)) if target else 'unknown'
    return issues

def installed_identities():
    output = run('/usr/bin/security','find-identity','-v',capture_output=True,text=True).stdout
    identities = {}
    for digest, name in re.findall(r'^\s*\d+\)\s+([0-9a-fA-F]{40})\s+"([^"]+)"', output, re.M):
        identities.setdefault(name, set()).add(digest.lower())
    return identities

def release_url(value, schemes, description):
    try:
        url = urlsplit(value)
        if (url.scheme not in schemes or not url.hostname or url.username is not None or
                url.password is not None or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value)):
            raise ValueError
        if url.port == 0:
            raise ValueError
    except ValueError:
        raise argparse.ArgumentTypeError('Provide '+description+'.') from None
    return value

def privacy_policy_url(value):
    return release_url(value, ('https',), 'the published HTTPS privacy policy URL')

def support_url(value):
    return release_url(value, ('http','https'), 'the public support URL with contact information')

def strip_finder_metadata(app):
    # Only these display/resource attributes prevent strict code signing.
    # Security attributes, including quarantine and provenance, are untouched.
    for attribute in ('com.apple.FinderInfo','com.apple.ResourceFork'):
        subprocess.run(['/usr/bin/xattr','-dr',attribute,str(app)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def distribution(args, work):
    requested = (args.profile,args.app_identity,args.installer_identity)
    if not any(requested):
        return HERE/'App.entitlements', '-'
    if not all(requested) or args.bundle_id == QA_ID:
        raise ValueError('Distribution requires the registered bundle ID, provisioning profile, app identity and installer identity.')
    if not args.app_identity.startswith(('Apple Distribution:','3rd Party Mac Developer Application:')):
        raise ValueError('Provide an App Store application signing identity.')
    if not args.installer_identity.startswith(('Mac Installer Distribution:','3rd Party Mac Developer Installer:')):
        raise ValueError('Provide an App Store installer signing identity.')
    if not args.privacy_policy_url:
        raise ValueError('Distribution requires the published privacy policy URL in --privacy-policy-url.')
    if not args.support_url:
        raise ValueError('Distribution requires the public support URL in --support-url.')
    identities = installed_identities()
    for identity in (args.app_identity,args.installer_identity):
        if identity not in identities:
            raise ValueError('Signing identity and private key are unavailable: '+identity)
    profile = plistlib.loads(run('/usr/bin/security','cms','-D','-i',args.profile,capture_output=True).stdout)
    if profile['ExpirationDate'] <= dt.datetime.now(dt.timezone.utc).replace(tzinfo=None):
        raise ValueError('Provisioning profile has expired.')
    if 'ProvisionedDevices' in profile or profile.get('ProvisionsAllDevices'):
        raise ValueError('Use a Mac App Store Connect distribution profile. This profile is for device installation.')
    if not any(platform in ('OSX', 'macOS') for platform in profile.get('Platform', [])):
        raise ValueError('The provisioning profile must include the macOS platform.')
    entitlements = profile['Entitlements']
    application_key = 'com.apple.application-identifier'
    application_id = entitlements.get(application_key)
    team = entitlements.get('com.apple.developer.team-identifier')
    # Older App IDs can have an explicitly provisioned prefix different from their team ID.
    prefixes = profile.get('ApplicationIdentifierPrefix', [team])
    if (not team or team not in profile.get('TeamIdentifier', [team]) or
            not any(prefix and application_id == prefix+'.'+args.bundle_id for prefix in prefixes) or
            entitlements.get('com.apple.security.get-task-allow')):
        raise ValueError('Provisioning profile must match the exact Mac App Store bundle and team.')
    profile_certs = {hashlib.sha1(cert).hexdigest() for cert in profile.get('DeveloperCertificates', [])}
    allowed = sorted(identities[args.app_identity] & profile_certs)
    if not allowed:
        raise ValueError('The provisioning profile does not include the selected app signing certificate.')
    values = plistlib.loads((HERE/'App.entitlements').read_bytes())
    values.update({application_key:application_id,'com.apple.developer.team-identifier':team})
    signed_entitlements = work/'Distribution.entitlements'
    signed_entitlements.write_bytes(plistlib.dumps(values))
    return signed_entitlements, allowed[0]

def main():
    package=json.loads((ROOT/'package.json').read_text())
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-number',required=True)
    parser.add_argument('--bundle-id',default=QA_ID)
    parser.add_argument('--profile',type=Path)
    parser.add_argument('--app-identity')
    parser.add_argument('--installer-identity')
    parser.add_argument('--privacy-policy-url',type=privacy_policy_url,
                        help='Published HTTPS privacy policy URL shown in the app and App Store Connect.')
    parser.add_argument('--support-url',type=support_url,default=package['bugs']['url'],
                        help='Override the public Nexo support page shown in the app and App Store Connect.')
    parser.add_argument('--preflight',action='store_true',help='Check the signing configuration without compiling.')
    parser.add_argument('--reuse-shell',action='store_true',help='Reuse the already compiled local QA shell if Swift sources are unchanged.')
    parser.add_argument('--output-dir',type=Path,default=BUILD,help='Build directory for intermediate files and candidates.')
    args=parser.parse_args()
    if not re.fullmatch(r'[1-9][0-9]{0,3}',args.build_number):
        parser.error('Use an increasing integer build number from 1 to 9999.')
    if args.bundle_id=='studio.voltfigure.native' or not re.fullmatch(r'[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+',args.bundle_id):
        parser.error('Invalid bundle identifier.')
    if os.uname().machine != 'arm64':
        parser.error('The audited runtime supports Apple silicon only.')
    version=package['version']
    output=args.output_dir.resolve()
    final=output/'candidates'/f'{version}-{args.build_number}-{args.bundle_id}'
    final.parent.mkdir(parents=True,exist_ok=True)
    if final.exists() and not args.preflight:parser.error('Build already exists. Choose a new build number.')
    # Finder can add extended attributes to a visible .app while it is being
    # signed. Keep the staging directory hidden until verification completes.
    with tempfile.TemporaryDirectory(prefix='.candidate-',dir=output) as staging:
        work=Path(staging)
        try:
            entitlements, identity=distribution(args,work)
        except ValueError as error:
            parser.error(str(error))
        if args.preflight:
            print(json.dumps({'bundleID':args.bundle_id,'mode':'distribution' if args.profile else 'ad-hoc QA',
                'profileAndIdentitiesVerified':bool(args.profile),'privacyPolicyConfigured':bool(args.privacy_policy_url),
                'supportURLConfigured':bool(args.support_url),
                'compiled':False},indent=2))
            return
        shell=output/'native/Nexo.app'
        if args.reuse_shell:
            if args.profile:parser.error('Distribution always compiles a fresh shell.')
            binary=shell/'Contents/MacOS/Nexo'
            if not binary.is_file() or any(file.stat().st_mtime_ns>binary.stat().st_mtime_ns
               for file in (ROOT/'macOS/Sources').rglob('*.swift')):
                parser.error('Local QA shell missing or older than Swift sources.')
        else:
            run('/bin/zsh',ROOT/'macOS/build.sh','--store-shell',shell.parent)
        app=work/'Nexo'
        module=importlib.util.spec_from_file_location('portable',ROOT/'scripts/package-macos-portable.py')
        package=importlib.util.module_from_spec(module);module.loader.exec_module(package)
        # Verify a private staging copy. Finder may keep updating the visible .app.
        with tempfile.TemporaryDirectory(prefix='.shell-',dir=work) as staging_shell:
            compiled=Path(staging_shell)/'Nexo'
            shutil.copytree(shell,compiled,symlinks=True)
            strip_finder_metadata(compiled)
            run('/usr/bin/codesign','--verify','--strict',compiled)
            package.package(compiled,app,work/'package-audit.json')
        contents=app/'Contents'
        resources=contents/'Resources'
        (resources/'portable-manifest.json').unlink()
        shutil.copy2(HERE/'PrivacyInfo.xcprivacy',resources)
        plist_path=contents/'Info.plist'
        info=plistlib.loads(plist_path.read_bytes())
        if not info.get('NSMicrophoneUsageDescription', '').strip():
            raise ValueError('The microphone permission prompt needs a usage description.')
        info.update(CFBundleIdentifier=args.bundle_id,CFBundleVersion=args.build_number,
                    LSApplicationCategoryType='public.app-category.productivity')
        if args.privacy_policy_url:
            info[PRIVACY_POLICY]=args.privacy_policy_url
        else:
            shutil.copy2(HERE/'StorePrivacy.txt',resources)
        if args.support_url:
            info[SUPPORT_URL]=args.support_url
        plist_path.write_bytes(plistlib.dumps(info))
        if args.profile:shutil.copy2(args.profile,contents/'embedded.provisionprofile')
        minimum=info['LSMinimumSystemVersion']
        audit=json.loads((work/'package-audit.json').read_text())
        locations=place_runtime_code(app,audit['nativeObjects'],minimum)
        objects=list(runtime_mach_objects(app))
        if {str(file.relative_to(contents)) for file,_ in objects} != set(locations.values()):
            raise ValueError('The runtime code inventory changed after bundle placement.')
        issues=deployment_issues(app,[contents/'MacOS/Nexo',*(file for file,_ in objects)],minimum)
        if args.profile and issues:
            raise ValueError(f'Bundled code exceeds the advertised macOS {minimum} minimum or lacks an arm64 target: {issues}')
        # The generated staging copy can inherit Finder metadata, which
        # codesign rejects. Keep quarantine and provenance attributes intact.
        strip_finder_metadata(app)
        counts={'executables':0,'libraries':0}
        for file,executable in objects:
            flags=['--entitlements',HERE/'Helper.entitlements'] if executable else []
            run('/usr/bin/codesign','--force','--sign',identity,*flags,file,capture_output=True)
            counts['executables' if executable else 'libraries']+=1
        run('/usr/bin/codesign','--force','--sign',identity,'--entitlements',entitlements,app)
        signed_entitlements = plistlib.loads(run('/usr/bin/codesign','--display','--entitlements','-','--xml',app,capture_output=True).stdout)
        if signed_entitlements.get(MICROPHONE) is not True:
            raise ValueError('The signed application lacks the App Sandbox microphone entitlement.')
        if signed_entitlements.get('com.apple.security.network.server') is not True:
            raise ValueError('The signed application lacks the App Sandbox entitlement for the local Codex connector.')
        # Verify the sealed payload before the .app suffix invites Finder or
        # File Provider to apply bundle-display metadata.
        run('/usr/bin/codesign','--verify','--strict','--deep',app)
        verify_runtime_code_seal(contents,locations)
        target=work/'Nexo.app'
        app.rename(target)
        app=target
        contents=app/'Contents'
        for resource in ('Info.plist','Resources/PrivacyInfo.xcprivacy'):
            run('/usr/bin/plutil','-lint',contents/resource)
        if args.installer_identity:
            strip_finder_metadata(app)
            pkg=work/'Nexo.pkg'
            run('/usr/bin/productbuild','--component',app,'/Applications','--sign',args.installer_identity,pkg)
            run('/usr/sbin/pkgutil','--check-signature',pkg)
        # Check the visible .app in its final directory. File Provider can attach
        # Finder metadata when a sealed staging tree becomes visible on Desktop.
        final.mkdir()
        app=app.rename(final/'Nexo.app')
        delivery_check=subprocess.run(['/usr/bin/codesign','--verify','--deep','--strict',str(app)],
                                      capture_output=True,text=True)
        verified=delivery_check.returncode==0
        checked_at=dt.datetime.now(dt.timezone.utc).isoformat()
        audit.update(path=str(app),delivery='Mac App Store local candidate',signatureVerified=verified,
                     minimumSystem=minimum,deploymentIssues=issues,nativeCodeLayout=locations,
                     manifestHashScope='source bytes before Mach-O relocation and final code signing')
        (work/'package-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2)+'\n')
        (work/'store-build.json').write_text(json.dumps({'version':version,'build':args.build_number,
            'bundleID':args.bundle_id,'signature':'distribution' if args.profile else 'ad-hoc QA',
            'signedMachO':counts,'verifiedCodeSignature':verified,'signatureCheckedAt':checked_at,
            'installerBuilt':bool(args.installer_identity),'deploymentIssues':issues,
            'verifiedNestedRuntimeCode':len(locations),
            'microphoneEntitlementVerified':True,'codexListenerEntitlementVerified':True,
            'privacyPolicyConfigured':bool(args.privacy_policy_url),'supportURLConfigured':bool(args.support_url),
            'uploaded':False,'architecture':'arm64','bundle':str(final/'Nexo.app')},indent=2)+'\n')
        for file in work.iterdir():
            file.rename(final/file.name)
        if not verified:
            raise ValueError('Final candidate failed strict signature verification. '
                             'Check the delivery directory and build into a local QA directory. '
                             +delivery_check.stderr.strip())
    print(final)

if __name__=='__main__':
    main()

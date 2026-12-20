import {useState} from 'react';
import {Linking, Pressable, Text, View} from 'react-native';
import {ChevronDown, ChevronUp, KeyRound, Mail, Phone, Smartphone} from 'lucide-react-native';
import {palette} from '../../src/theme';
import {
    formatDeviceFriendlyName,
    getInitials,
    type ResolvedPersonDetails
} from '../utils/personDisplay';

export interface PersonDetailCardProps {
    person: ResolvedPersonDetails;
    organization?: string;
    title?: string;
    phones?: string[];
    extraEmails?: string[];
    compact?: boolean;
}

/**
 * Human-first person identity card showing avatar, name, relationship badge,
 * contact details, and connected device state while keeping cryptographic hashes tucked away.
 */
export function PersonDetailCard({
    person,
    organization,
    title,
    phones = [],
    extraEmails = [],
    compact = false
}: PersonDetailCardProps) {
    const [showKey, setShowKey] = useState(false);

    const emails = [
        ...(person.email ? [person.email] : []),
        ...extraEmails.filter(e => e.toLowerCase() !== person.email?.toLowerCase())
    ];
    const roleLine = [title, organization, person.productSuffix].filter(Boolean).join(' · ');

    return (
        <View
            style={{
                borderRadius: 16,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.surface,
                padding: compact ? 12 : 16,
                gap: compact ? 10 : 12
            }}>
            <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
                <View style={{position: 'relative'}}>
                    <View
                        style={{
                            width: compact ? 44 : 52,
                            height: compact ? 44 : 52,
                            borderRadius: compact ? 22 : 26,
                            backgroundColor: palette.accentSoft,
                            borderWidth: 1,
                            borderColor: palette.accentBorder,
                            alignItems: 'center',
                            justifyContent: 'center'
                        }}>
                        <Text
                            style={{
                                fontSize: compact ? 16 : 19,
                                fontWeight: '700',
                                color: palette.accent
                            }}>
                            {getInitials(person.displayName)}
                        </Text>
                    </View>
                    {person.isConnected ? (
                        <View
                            style={{
                                position: 'absolute',
                                right: 0,
                                bottom: 0,
                                width: 13,
                                height: 13,
                                borderRadius: 7,
                                backgroundColor: palette.success,
                                borderWidth: 2,
                                borderColor: palette.surface
                            }}
                        />
                    ) : null}
                </View>

                <View style={{flex: 1, gap: 3}}>
                    <View style={{flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6}}>
                        <Text
                            numberOfLines={1}
                            style={{
                                fontSize: compact ? 16 : 19,
                                fontWeight: '700',
                                color: palette.text
                            }}>
                            {person.displayName}
                        </Text>
                        {person.relationship ? (
                            <View
                                style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 2,
                                    borderRadius: 999,
                                    backgroundColor:
                                        person.relationship === 'This person' || person.relationship === 'Owner'
                                            ? palette.accentSoft
                                            : palette.surfaceMuted,
                                    borderWidth: 1,
                                    borderColor:
                                        person.relationship === 'This person' || person.relationship === 'Owner'
                                            ? palette.accentBorder
                                            : palette.border
                                }}>
                                <Text
                                    style={{
                                        fontSize: 11,
                                        fontWeight: '600',
                                        color:
                                            person.relationship === 'This person' || person.relationship === 'Owner'
                                                ? palette.accent
                                                : palette.textMuted
                                    }}>
                                    {person.relationship}
                                </Text>
                            </View>
                        ) : null}
                    </View>

                    {person.handle && emails.length === 0 ? (
                        <Text numberOfLines={1} style={{fontSize: 13, color: palette.textMuted}}>
                            {person.handle}
                        </Text>
                    ) : null}

                    {roleLine ? (
                        <Text numberOfLines={2} style={{fontSize: 13, color: palette.textMuted}}>
                            {roleLine}
                        </Text>
                    ) : null}

                    {person.isConnected ? (
                        <Text style={{fontSize: 12, fontWeight: '600', color: palette.success}}>
                            Connected now{person.endpointCount > 1 ? ` · ${person.endpointCount} endpoints` : ''}
                        </Text>
                    ) : person.endpointCount > 0 ? (
                        <Text style={{fontSize: 12, color: palette.textMuted}}>
                            Paired · {person.endpointCount} {person.endpointCount === 1 ? 'endpoint' : 'endpoints'}
                        </Text>
                    ) : null}
                </View>
            </View>

            {emails.length > 0 || phones.length > 0 ? (
                <View
                    style={{
                        borderTopWidth: 1,
                        borderTopColor: palette.border,
                        paddingTop: 10,
                        gap: 8
                    }}>
                    {emails.map(email => (
                        <Pressable
                            key={email}
                            accessibilityRole="link"
                            onPress={() => void Linking.openURL(`mailto:${email}`).catch(() => {})}
                            style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                            <Mail size={15} color={palette.textMuted} />
                            <Text selectable style={{fontSize: 14, color: palette.text, flex: 1}}>
                                {email}
                            </Text>
                        </Pressable>
                    ))}
                    {phones.map(phone => (
                        <Pressable
                            key={phone}
                            accessibilityRole="link"
                            onPress={() => void Linking.openURL(`tel:${phone}`).catch(() => {})}
                            style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
                            <Phone size={15} color={palette.textMuted} />
                            <Text selectable style={{fontSize: 14, color: palette.text, flex: 1}}>
                                {phone}
                            </Text>
                        </Pressable>
                    ))}
                </View>
            ) : null}

            {person.devices.length > 0 ? (
                <View
                    style={{
                        borderTopWidth: 1,
                        borderTopColor: palette.border,
                        paddingTop: 10,
                        gap: 6
                    }}>
                    <Text
                        style={{
                            fontSize: 11,
                            fontWeight: '700',
                            letterSpacing: 0.4,
                            color: palette.textMuted
                        }}>
                        DEVICES
                    </Text>
                    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6}}>
                        {person.devices.map(device => (
                            <View
                                key={device.instanceId}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 999,
                                    backgroundColor: device.isConnected ? palette.successSoft : palette.surfaceMuted,
                                    borderWidth: 1,
                                    borderColor: device.isConnected ? palette.successBorder : palette.border
                                }}>
                                <Smartphone
                                    size={12}
                                    color={device.isConnected ? palette.success : palette.textMuted}
                                />
                                <Text
                                    style={{
                                        fontSize: 12,
                                        fontWeight: '600',
                                        color: device.isConnected ? palette.success : palette.textMuted
                                    }}>
                                    {formatDeviceFriendlyName(device)}
                                    {device.isConnected ? ' · Online' : ''}
                                </Text>
                            </View>
                        ))}
                    </View>
                </View>
            ) : null}

            {person.personId ? (
                <View style={{borderTopWidth: 1, borderTopColor: palette.border, paddingTop: 8}}>
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setShowKey(prev => !prev)}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingVertical: 2
                        }}>
                        <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
                            <KeyRound size={13} color={palette.textMuted} />
                            <Text style={{fontSize: 12, fontWeight: '600', color: palette.textMuted}}>
                                Verified ONE Identity
                            </Text>
                        </View>
                        {showKey ? (
                            <ChevronUp size={15} color={palette.textMuted} />
                        ) : (
                            <ChevronDown size={15} color={palette.textMuted} />
                        )}
                    </Pressable>
                    {showKey ? (
                        <Text
                            selectable
                            style={{
                                marginTop: 6,
                                fontSize: 11,
                                fontFamily: 'Menlo',
                                color: palette.textMuted
                            }}>
                            {person.personId}
                        </Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

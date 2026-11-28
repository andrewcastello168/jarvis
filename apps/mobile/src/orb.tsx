import { useEffect, useId, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, G, Path, RadialGradient, Stop } from 'react-native-svg';
import { useJarvis } from './state';

const points = Array.from({ length: 310 }, (_, i) => {
  const angle = i * 2.3999632;
  const radius = 91 * Math.sqrt((i + 0.5) / 310);
  return {
    x: 120 + Math.cos(angle) * radius,
    y: 120 + Math.sin(angle) * radius,
    size: i % 13 === 0 ? 1.05 : 0.35 + (i % 6) * 0.11,
    opacity: 0.12 + (i % 9) * 0.071,
  };
});

export function OrbitMark({ size = 28 }: { size?: number }) {
  const { colors } = useJarvis();
  const tint = colors.accent;
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Svg width={size} height={size} viewBox="0 0 28 28">
      <Circle cx={14} cy={14} r={10.8} fill="none" stroke={tint} strokeWidth={1.15} opacity={0.58} />
      <Ellipse cx={14} cy={14} rx={12.2} ry={5.4} fill="none" transform="rotate(-37 14 14)" stroke={tint} strokeWidth={1.3} />
      <Circle cx={14} cy={14} r={2.1} fill={tint} />
      <Circle cx={23.8} cy={7.7} r={1.45} fill={tint} />
    </Svg>
  </View>;
}

export function Orb({ size, active = false }: { size: number; active?: boolean }) {
  const { reducedMotion } = useJarvis();
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const motion = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reducedMotion) {
      motion.setValue(0);
      return;
    }
    const duration = active ? 1800 : 3600;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(motion, { toValue: 1, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
      Animated.timing(motion, { toValue: 0, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [active, motion, reducedMotion]);

  const scale = motion.interpolate({ inputRange: [0, 1], outputRange: [0.98, active ? 1.085 : 1.045] });
  const rotation = motion.interpolate({ inputRange: [0, 1], outputRange: ['-3deg', '5deg'] });

  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale }, { rotate: rotation }] }]}>
        <Svg width={size} height={size} viewBox="0 0 240 240">
          <Defs>
            <RadialGradient id={`${id}halo`} cx="50%" cy="50%" rx="50%" ry="50%">
              <Stop offset="0" stopColor="#A1D66B" stopOpacity="0.31" />
              <Stop offset="0.58" stopColor="#5D9F59" stopOpacity="0.23" />
              <Stop offset="1" stopColor="#5D9F59" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id={`${id}sphere`} cx="66%" cy="32%" rx="71%" ry="76%">
              <Stop offset="0" stopColor="#D7F2AA" stopOpacity="0.78" />
              <Stop offset="0.23" stopColor="#8CC674" stopOpacity="0.69" />
              <Stop offset="0.57" stopColor="#477960" stopOpacity="0.74" />
              <Stop offset="0.83" stopColor="#193F36" stopOpacity="0.87" />
              <Stop offset="1" stopColor="#0C2A22" stopOpacity="0.96" />
            </RadialGradient>
            <RadialGradient id={`${id}light`} cx="31%" cy="72%" rx="65%" ry="57%">
              <Stop offset="0" stopColor="#5DBCB0" stopOpacity="0.53" />
              <Stop offset="0.72" stopColor="#305953" stopOpacity="0.1" />
              <Stop offset="1" stopColor="#152B22" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Circle cx={120} cy={120} r={119} fill={`url(#${id}halo)`} />
          <Circle cx={120} cy={120} r={87} fill={`url(#${id}sphere)`} stroke="#B1E0A3" strokeOpacity={0.56} strokeWidth={0.9} />
          <Circle cx={120} cy={120} r={86.4} fill={`url(#${id}light)`} />
          <G transform="rotate(-27 120 120)">
            {[21, 36, 50, 65, 78, 86].map((ry, index) => <Ellipse key={ry} cx={120} cy={120} rx={86} ry={ry} fill="none" stroke="#CEEBC1" strokeOpacity={0.15 + index * 0.025} strokeWidth={0.67} />)}
            {[20, 37, 55, 71].map(rx => <Ellipse key={rx} cx={120} cy={120} rx={rx} ry={86} fill="none" stroke="#D0E9C0" strokeOpacity={0.22} strokeWidth={0.6} />)}
          </G>
          <G transform="rotate(-34 120 120)">
            <Ellipse cx={120} cy={120} rx={109} ry={41} fill="none" stroke="#CDF09F" strokeWidth={0.65} strokeOpacity={0.55} />
            <Ellipse cx={120} cy={120} rx={105} ry={47} fill="none" stroke="#A4CFB0" strokeWidth={0.55} strokeOpacity={0.37} />
            <Circle cx={228} cy={120} r={1.9} fill="#E8FFC6" />
            <Circle cx={36} cy={94} r={1.35} fill="#DCFFAF" />
          </G>
          <Path d="M 43 145 C 72 183 157 191 198 130" fill="none" stroke="#BBE9AA" strokeWidth={1} strokeOpacity={0.42} />
          <Path d="M 62 58 C 99 32 166 41 190 86" fill="none" stroke="#DFFFBC" strokeWidth={1.15} strokeOpacity={0.64} />
          {points.map(({ x, y, size: radius, opacity }, i) => <Circle key={i} cx={x} cy={y} r={radius} fill={i % 4 === 0 ? '#E8FFBB' : '#B8ECD0'} opacity={opacity} />)}
        </Svg>
      </Animated.View>
    </View>
  );
}

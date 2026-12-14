import React from 'react';
import { Button } from '@heroui/react';
import { useNavigate } from 'react-router-dom';

type HomeMode = 'watch' | 'listen';

function HomeModeNav({ mode }: { mode: HomeMode }) {
  const navigate = useNavigate();
  return (
    <div className="mb-6 flex gap-2" role="tablist" aria-label="Watch or Listen">
      <Button
        role="tab"
        aria-selected={mode === 'watch'}
        color={mode === 'watch' ? 'primary' : 'default'}
        variant={mode === 'watch' ? 'solid' : 'flat'}
        onPress={() => navigate('/')}
      >
        Watch
      </Button>
      <Button
        role="tab"
        aria-selected={mode === 'listen'}
        color={mode === 'listen' ? 'primary' : 'default'}
        variant={mode === 'listen' ? 'solid' : 'flat'}
        onPress={() => navigate('/listen')}
      >
        Listen
      </Button>
    </div>
  );
}

export default HomeModeNav;
